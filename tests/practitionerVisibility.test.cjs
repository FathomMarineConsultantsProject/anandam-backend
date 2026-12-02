// Run: npx tsc --outDir .test-build && node --test tests/practitionerVisibility.test.cjs
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  bookablePractitionerWhere,
  canEngage,
  publicPractitionerWhere,
  resolveTransition,
  sanitizeExternalUrl,
  toPublicPractitioner,
} = require('../.test-build/services/practitionerVisibility');

const STATUSES = ['DRAFT', 'PENDING_REVIEW', 'APPROVED', 'REJECTED', 'SUSPENDED'];
const ACTIONS = ['APPROVE', 'REJECT', 'SUSPEND', 'REINSTATE', 'PUBLISH', 'UNPUBLISH'];
const ALLOWED = {
  APPROVE: 'PENDING_REVIEW', REJECT: 'PENDING_REVIEW', SUSPEND: 'APPROVED',
  REINSTATE: 'SUSPENDED', PUBLISH: 'APPROVED', UNPUBLISH: 'APPROVED',
};

const profile = (approvalStatus, extra = {}) => ({
  approvalStatus, onboardingCompleted: true, approvedAt: new Date(), ...extra,
});
const options = (extra = {}) => ({ reviewerId: 'admin', reason: 'Missing certificate', ...extra });

test('every action is allowed from exactly one state', () => {
  for (const action of ACTIONS) {
    for (const status of STATUSES) {
      const result = resolveTransition(profile(status), action, options());
      if (ALLOWED[action] === status) {
        assert.ok(result.data, `${action} from ${status}`);
        assert.equal(result.data.reviewedById, 'admin');
      } else {
        assert.equal(result.error.status, 409, `${action} from ${status}`);
      }
    }
  }
});

test('approve publishes by default and can leave the profile hidden', () => {
  const live = resolveTransition(profile('PENDING_REVIEW'), 'APPROVE', options()).data;
  assert.equal(live.approvalStatus, 'APPROVED');
  assert.equal(live.isVisible, true);
  assert.ok(live.approvedAt);
  assert.equal(live.rejectionReason, null);
  const hidden = resolveTransition(profile('PENDING_REVIEW'), 'APPROVE', options({ publish: false })).data;
  assert.equal(hidden.isVisible, false);
});

test('reject and suspend always hide; reinstate does not republish', () => {
  assert.equal(resolveTransition(profile('PENDING_REVIEW'), 'REJECT', options()).data.isVisible, false);
  assert.equal(resolveTransition(profile('APPROVED'), 'SUSPEND', options()).data.isVisible, false);
  assert.equal(resolveTransition(profile('SUSPENDED'), 'REINSTATE', options()).data.isVisible, false);
});

test('invalid input is refused', () => {
  const pending = profile('PENDING_REVIEW');
  assert.equal(resolveTransition(pending, 'REJECT', options({ reason: '  ' })).error.status, 400);
  assert.equal(resolveTransition(pending, 'REJECT', options({ reason: 'x'.repeat(1001) })).error.status, 400);
  assert.equal(resolveTransition(pending, 'APPROVE', options({ publish: 'yes' })).error.status, 400);
  assert.equal(resolveTransition(pending, 'toString', options()).error.status, 400);
  assert.equal(resolveTransition(profile('PENDING_REVIEW', { onboardingCompleted: false }), 'APPROVE', options()).error.status, 409);
  assert.equal(resolveTransition(profile('SUSPENDED', { approvedAt: null }), 'REINSTATE', options()).error.status, 409);
});

test('eligibility rules', () => {
  assert.equal(publicPractitionerWhere.approvalStatus, 'APPROVED');
  assert.equal(publicPractitionerWhere.isVisible, true);
  assert.equal(bookablePractitionerWhere.acceptingNewClients, true);
  assert.equal(canEngage({ approvalStatus: 'APPROVED', role: 'PRACTITIONER' }), true);
  for (const approvalStatus of STATUSES.filter((s) => s !== 'APPROVED')) {
    assert.equal(canEngage({ approvalStatus, role: 'PRACTITIONER' }), false);
  }
  assert.equal(canEngage({ approvalStatus: 'APPROVED', role: 'USER' }), false);
});

test('public mapper drops private data', () => {
  const result = toPublicPractitioner({
    id: '1', slug: 'a', userId: 'secret-user', rejectionReason: 'secret-reason', reviewedById: 'secret-admin',
    approvalStatus: 'APPROVED', profileImagePathname: 'secret-path', websiteUrl: 'javascript:alert(1)',
    documents: [{ blobUrl: 'secret-doc' }],
    user: { fullName: 'A', email: 'secret@x.com', contactNumber: 'secret-phone', homeCountry: 'secret-home', avatarMode: 'AVATAR', avatarId: 'avatar-3' },
    qualifications: [{ id: 'q', qualificationName: 'MSc', institution: 'U', year: 2020, practitionerId: 'secret-pid' }],
  });
  assert.ok(!JSON.stringify(result).includes('secret'));
  assert.equal(result.websiteUrl, null);
  assert.equal(result.user.avatarId, 'avatar-3');
  // Plain strings, so older frontends can render them.
  assert.deepEqual(result.qualifications, ['MSc, U, 2020']);
});

test('external links allow only web URLs', () => {
  assert.equal(sanitizeExternalUrl('example.com/me'), 'https://example.com/me');
  assert.equal(sanitizeExternalUrl('http://example.com'), 'http://example.com/');
  assert.equal(sanitizeExternalUrl('example.com:8080/a'), 'https://example.com:8080/a');
  for (const bad of ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'data:text/html,x', 'mailto:a@b.com', 'https://user:pw@example.com', 'not a url', 'localhost', '', null, 5]) {
    assert.equal(sanitizeExternalUrl(bad), null, String(bad));
  }
});
