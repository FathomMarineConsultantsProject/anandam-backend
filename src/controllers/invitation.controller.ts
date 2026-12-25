/** Marketplace invitations: authenticated preparation + member inbox.
 * Composing a message in an external app is NOT delivery confirmation.
 */
import { Request, Response } from 'express';
import { randomBytes } from 'node:crypto';
import { Prisma, PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const EMAIL_RE = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
const INVITEE_TYPES = new Set(['PRACTITIONER', 'RESORT', 'SEAFARER', 'FAMILY']);
const CHANNELS = new Set(['EMAIL', 'WHATSAPP', 'SMS']);
const TONES = new Set(['WARM', 'PROFESSIONAL', 'SHIP']);

class InviteError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}
const bad = (status: number, code: string, message: string): never => { throw new InviteError(status, code, message); };
const text = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const currentId = (req: Request): string => {
  const uid = (req as any).user?.userId;
  if (typeof uid !== 'string' || !uid) return bad(401, 'UNAUTHORIZED', 'Sign in to send an invitation.');
  return uid;
};
const newToken = () => randomBytes(24).toString('base64url');
const validEmail = (raw: string) => EMAIL_RE.test(raw) && raw.length <= 254;
const normalizePhone = (input: string) => input.replace(/[\s().-]/g, '');
const validPhone = (value: string) => /^\+?[0-9]{8,15}$/.test(value);
const wrap = (handler: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response) => {
  try { await handler(req, res); }
  catch (err: any) {
    if (err instanceof InviteError) { res.status(err.status).json({ code: err.code, message: err.message }); return; }
    console.error('Invitation API error:', err);
    const missing = err?.code === 'P2021' || err?.code === 'P2022';
    res.status(500).json({ code: missing ? 'INVITATION_SCHEMA_MISSING' : 'INVITATION_ERROR',
      message: missing ? 'Invitation database setup is required on the backend.' : 'Unable to prepare invitation. Please try again.' });
  }
};
async function sender(req: Request) {
  const uid = currentId(req);
  const user = await prisma.user.findUnique({ where: { id: uid }, select: { id: true, email: true, fullName: true } });
  if (!user) return bad(401, 'ACCOUNT_MISSING', 'Your Anandum account was not found.');
  return user!;
}
async function memberForEmail(email: string, senderId: string) {
  if (!email) return null;
  return prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' }, id: { not: senderId } }, select: { id: true } });
}
async function notifyMember(userId: string | null, invitationId: string, senderName: string, kind: string) {
  if (!userId) return;
  await prisma.notification.create({ data: {
    userId,
    type: 'INVITATION_RECEIVED',
    title: 'You have an Anandum invitation',
    message: `${senderName} invited you to Anandum${kind === 'PRACTITIONER' ? ' as a practitioner or coach' : kind === 'RESORT' ? ' as a resort or host' : ''}. Open Marketplace → Invite to respond.`,
    entityType: 'INVITATION', entityId: invitationId,
  } });
}
async function limitUser(senderId: string, requested: number) {
  // Limit automated in-app invitations even though email delivery is external.
  const from = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const count = await prisma.marketplaceInvitation.count({ where: { senderId, createdAt: { gte: from }, kind: { not: 'PERSONAL_LINK' } } });
  if (count + requested > 100) return bad(429, 'INVITATION_LIMIT', 'Limit of 100 prepared invitations in 24 hours. Please try again later.');
}

export const personalInvitationLink = wrap(async (req, res) => {
  const me = await sender(req);
  let existing = await prisma.marketplaceInvitation.findFirst({ where: { senderId: me.id, kind: 'PERSONAL_LINK' }, select: { inviteToken: true }, orderBy: { createdAt: 'asc' } });
  if (!existing) {
    existing = await prisma.marketplaceInvitation.create({ data: {
      senderId: me.id, inviteToken: newToken(), kind: 'PERSONAL_LINK', channel: 'LINK',
      tone: 'WARM', message: 'Join me on Anandum.', status: 'PREPARED'
    }, select: { inviteToken: true } });
  }
  res.json({ token: existing!.inviteToken, signupPath: `/signup?ref=${encodeURIComponent(existing!.inviteToken)}`, senderName: me.fullName });
});

export const prepareSingleInvitation = wrap(async (req, res) => {
  const me = await sender(req);
  const b: any = req.body || {};
  const kind = text(b.kind, 30).toUpperCase();
  const channel = text(b.channel, 20).toUpperCase();
  const tone = text(b.tone, 20).toUpperCase();
  const recipientName = text(b.recipientName, 100);
  const recipientCity = text(b.recipientCity, 120);
  const specialty = text(b.specialty, 100);
  const relationship = text(b.relationship, 100);
  const message = text(b.message, 3000);
  const address = text(b.destination, 254);
  if (!INVITEE_TYPES.has(kind)) return bad(422, 'INVALID_KIND', 'Choose who you would like to invite.');
  if (!CHANNELS.has(channel)) return bad(422, 'INVALID_CHANNEL', 'Choose email, WhatsApp or text message.');
  if (!TONES.has(tone)) return bad(422, 'INVALID_TONE', 'Choose a message tone.');
  if (!recipientName || !recipientCity || !relationship || !message) return bad(422, 'MISSING_FIELDS', 'Enter their name, city, how you know them and your message.');
  const email = channel === 'EMAIL' ? address.toLowerCase() : null;
  const phone = channel !== 'EMAIL' ? normalizePhone(address) : null;
  if (email && !validEmail(email)) return bad(422, 'INVALID_EMAIL', 'Enter a valid recipient email address.');
  if (phone && !validPhone(phone)) return bad(422, 'INVALID_PHONE', 'Enter a phone number with country code (8–15 digits).');
  if (!email && !phone) return bad(422, 'INVALID_DESTINATION', 'Enter the recipient email address or phone number.');
  if (email && email.toLowerCase() === me.email.toLowerCase()) return bad(422, 'SELF_INVITE', 'Use a different email address from your own.');
  await limitUser(me.id, 1);
  const recipient = email ? await memberForEmail(email, me.id) : null;
  const invite = await prisma.marketplaceInvitation.create({ data: {
    senderId: me.id, recipientUserId: recipient?.id ?? null,
    inviteToken: newToken(), kind, channel, recipientName, recipientCity, specialty,
    recipientEmail: email, recipientPhone: phone, relationship, tone, message, status: 'PREPARED'
  }, select: { id: true, inviteToken: true } });
  try { await notifyMember(recipient?.id ?? null, invite.id, me.fullName, kind); }
  catch (error) { console.error('Invitation notification create failed:', error); }
  // Deliberately do not reveal whether the recipient has an existing account.
  res.status(201).json({ id: invite.id, token: invite.inviteToken, signupPath: `/signup?ref=${encodeURIComponent(invite.inviteToken)}`, senderName: me.fullName, state: 'COMPOSE_NOT_SENT' });
});

export const prepareBulkInvitations = wrap(async (req, res) => {
  const me = await sender(req);
  const raw = req.body?.emails;
  if (!Array.isArray(raw)) return bad(422, 'INVALID_LIST', 'Provide a list of email addresses.');
  const emails = [...new Set(raw.map((e: any) => text(e, 254).toLowerCase()).filter(Boolean))];
  if (emails.length < 1 || emails.length > 50) return bad(422, 'BULK_LIMIT', 'Enter 1 to 50 unique email addresses.');
  if (emails.some(e => !validEmail(e))) return bad(422, 'INVALID_EMAIL', 'One or more email addresses are invalid.');
  if (emails.includes(me.email.toLowerCase())) return bad(422, 'SELF_INVITE', 'Remove your own email address from the list.');
  await limitUser(me.id, emails.length);
  const link = await prisma.marketplaceInvitation.findFirst({ where: { senderId: me.id, kind: 'PERSONAL_LINK' }, select: { inviteToken: true } });
  const token = link?.inviteToken || newToken();
  if (!link) await prisma.marketplaceInvitation.create({ data: {
    senderId: me.id, inviteToken: token, kind: 'PERSONAL_LINK', channel: 'LINK', tone: 'WARM',
    message: 'Join me on Anandum.', status: 'PREPARED'
  } });
  // Store individual audit records; no email is sent by Anandam. The shared referral link
  // lets one BCC compose contain all recipients without exposing their addresses to each other.
  const members = await prisma.user.findMany({ where: { OR: emails.map(email => ({ email: { equals: email, mode: 'insensitive' as const } })) }, select: { id: true, email: true } });
  const byEmail = new Map(members.filter(m => m.id !== me.id).map(m => [m.email.toLowerCase(), m.id]));
  const stamp = Date.now();
  const creations = emails.map((email, index) => ({
    id: cryptoToken(), senderId: me.id, recipientUserId: byEmail.get(email) || null, inviteToken: newToken(),
    kind: 'BULK', channel: 'EMAIL', recipientEmail: email, tone: 'WARM',
    message: text(req.body?.message, 3000) || 'Join me on Anandum.', status: 'PREPARED',
    createdAt: new Date(stamp + index), updatedAt: new Date(stamp + index)
  }));
  await prisma.marketplaceInvitation.createMany({ data: creations });
  const notifications = creations.filter(row => row.recipientUserId).map(row => ({
    id: cryptoToken(), userId: row.recipientUserId!, type: 'INVITATION_RECEIVED' as const,
    title: 'You have an Anandum invitation',
    message: `${me.fullName} invited you to Anandum. Open Marketplace → Invite to respond.`,
    entityType: 'INVITATION', entityId: row.id
  }));
  if (notifications.length) {
    try { await prisma.notification.createMany({ data: notifications }); }
    catch (error) { console.error('Bulk invitation notification create failed:', error); }
  }
  res.status(201).json({ count: emails.length, signupPath: `/signup?ref=${encodeURIComponent(token)}`, senderName: me.fullName, state: 'COMPOSE_NOT_SENT' });
});
// Separate UUID is suitable for Prisma's String @id fields and avoids predictable IDs.
const cryptoToken = () => randomBytes(16).toString('hex');

export const invitationInbox = wrap(async (req, res) => {
  const me = await sender(req);
  const incoming = await prisma.marketplaceInvitation.findMany({ where: {
    OR: [{ recipientUserId: me.id }, { recipientEmail: { equals: me.email, mode: 'insensitive' } }],
    kind: { not: 'PERSONAL_LINK' }
  }, orderBy: { createdAt: 'desc' }, take: 50,
  select: { id: true, kind: true, recipientName: true, specialty: true, message: true, status: true, createdAt: true,
    sender: { select: { fullName: true } } } });
  res.json({ invitations: incoming.map(({ sender, ...r }) => ({ ...r, senderName: sender.fullName })) });
});

export const acceptInvitation = wrap(async (req, res) => {
  const me = await sender(req);
  const id = text(req.params.id, 80);
  const invitation = await prisma.marketplaceInvitation.findUnique({ where: { id }, select: { recipientUserId: true, recipientEmail: true, senderId: true, kind: true, expiresAt: true } });
  if (!invitation || invitation.kind === 'PERSONAL_LINK' || invitation.senderId === me.id ||
      (invitation.recipientUserId !== me.id && invitation.recipientEmail?.toLowerCase() !== me.email.toLowerCase())) {
    return bad(404, 'NOT_FOUND', 'Invitation not found in your account.');
  }
  if (invitation.expiresAt && invitation.expiresAt.getTime() < Date.now()) return bad(410, 'INVITATION_EXPIRED', 'This invitation has expired.');
  const updated = await prisma.marketplaceInvitation.updateMany({ where: { id, status: 'PREPARED' },
    data: { recipientUserId: me.id, status: 'ACCEPTED', acceptedAt: new Date() } });
  if (!updated.count) return bad(409, 'ALREADY_HANDLED', 'This invitation has already been handled.');
  await prisma.notification.updateMany({ where: { userId: me.id, entityType: 'INVITATION', entityId: id }, data: { isRead: true, readAt: new Date() } });
  try { await prisma.notification.create({ data: {
    userId: invitation.senderId, type: 'INVITATION_RECEIVED', title: 'Your invitation was accepted',
    message: `${me.fullName} accepted your Anandum invitation.`, entityType: 'INVITATION', entityId: id
  } }); } catch (e) { console.error('Invitation accept notification failed:', e); }
  res.json({ id, status: 'ACCEPTED' });
});

const PIXEL = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
export const trackInvitationOpen = wrap(async (req, res) => {
  const token = text(req.params.token, 80);
  if (token) await prisma.marketplaceInvitation.updateMany({ where: { inviteToken: token, openedAt: null, OR: [{ adminManaged: true }, { kind: "CREATOR" }] }, data: { openedAt: new Date() } });
  res.setHeader('Content-Type', 'image/gif');
  res.setHeader('Cache-Control', 'no-store');
  res.end(PIXEL);
});

export async function acceptInvitationsOnSignup(userId: string, email: string, token?: string) {
  try {
    const now = new Date();
    const target = {
      status: 'PREPARED', senderId: { not: userId }, kind: "CREATOR",
      AND: [
        { OR: [{ expiresAt: null }, { expiresAt: { gte: now } }] },
        { OR: [{ recipientEmail: { equals: email, mode: 'insensitive' as const } }, ...(token ? [{ inviteToken: token }] : [])] },
      ],
    };
    const creatorInvite = await prisma.marketplaceInvitation.findFirst({ where: target, select: { id: true } });
    if (creatorInvite) {
      const account = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
      if (account?.role === 'PRACTITIONER') await prisma.practitionerProfile.updateMany({ where: { userId }, data: { isCreator: true } });
    }
    await prisma.marketplaceInvitation.updateMany({
      where: {
        status: 'PREPARED', senderId: { not: userId }, kind: { not: 'PERSONAL_LINK' },
        AND: [
          { OR: [{ expiresAt: null }, { expiresAt: { gte: now } }] },
          { OR: [{ recipientEmail: { equals: email, mode: 'insensitive' } }, ...(token ? [{ inviteToken: token }] : [])] },
        ],
      },
      data: { status: 'ACCEPTED', acceptedAt: now, recipientUserId: userId },
    });
  } catch (error) { console.error('Invitation signup match failed:', error); }
}
