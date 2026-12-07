'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkSlot, dayPlan, parseSchedule, slotsBetween, zonedToUtc } = require('../.test-build/services/availability');

const NOW = Date.parse('2026-01-01T00:00:00Z');
const iso = (value) => (value === null ? null : new Date(value).toISOString());
const rule = (weekday, startMinute, endMinute, extra = {}) =>
  ({ weekday, startMinute, endMinute, effectiveFrom: '2026-01-01', effectiveTo: null, intervalWeeks: 1, weeksOfMonth: [], ...extra });
const schedule = (extra = {}) => parseSchedule({
  timeZone: 'Europe/London', bufferBeforeMinutes: 0, bufferAfterMinutes: 0, minNoticeMinutes: 0, horizonDays: 365,
  rules: [0, 1, 2, 3, 4, 5, 6].map((day) => rule(day, 380, 600)), overrides: [], ...extra,
});

test('a 6:20 window keeps its minutes and follows the local clock across DST', () => {
  assert.equal(iso(zonedToUtc('2026-03-28', 380, 'Europe/London')), '2026-03-28T06:20:00.000Z');
  assert.equal(iso(zonedToUtc('2026-03-30', 380, 'Europe/London')), '2026-03-30T05:20:00.000Z');
  assert.equal(iso(zonedToUtc('2026-03-30', 380, 'Asia/Kolkata')), '2026-03-30T00:50:00.000Z');
});

test('times skipped by spring forward do not exist', () => {
  assert.equal(zonedToUtc('2026-03-29', 90, 'Europe/London'), null);
  assert.equal(iso(zonedToUtc('2026-03-29', 90, 'Europe/London', 'start')), '2026-03-29T01:00:00.000Z');
});

test('repeated autumn times use the first occurrence, and the window covers both', () => {
  assert.equal(iso(zonedToUtc('2026-10-25', 90, 'Europe/London')), '2026-10-25T00:30:00.000Z');
  assert.equal(iso(zonedToUtc('2026-10-25', 90, 'Europe/London', 'end')), '2026-10-25T01:30:00.000Z');
});

test('a window spanning the spring gap only offers the real time inside it', () => {
  const night = schedule({ rules: [rule(0, 0, 180)], startIntervalMinutes: 30 });
  const slots = slotsBetween(night, Date.parse('2026-03-29T00:00:00Z'), Date.parse('2026-03-29T12:00:00Z'), 60, [], NOW);
  assert.deepEqual(slots.map(iso), ['2026-03-29T00:00:00.000Z', '2026-03-29T00:30:00.000Z', '2026-03-29T01:00:00.000Z']);
  for (const start of slots) assert.ok(start + 3600000 <= Date.parse('2026-03-29T02:00:00Z'));
});

test('the whole duration and both buffers are checked', () => {
  const plan = schedule({ bufferBeforeMinutes: 5, bufferAfterMinutes: 10 });
  const at = (time) => Date.parse(`2026-06-10T${time}:00+01:00`);
  assert.equal(checkSlot(plan, at('09:10'), 50, [], NOW), null);
  assert.equal(checkSlot(plan, at('09:11'), 50, [], NOW), 'OUTSIDE_AVAILABILITY');
  const busy = [{ start: at('07:00'), end: at('07:50') }];
  assert.equal(checkSlot(plan, at('08:04'), 30, busy, NOW), 'BUSY');
  assert.equal(checkSlot(plan, at('08:05'), 30, busy, NOW), null);
});

test('adjacent windows either side of midnight join up', () => {
  const plan = schedule({ rules: [rule(3, 1320, 1440), rule(4, 0, 120)] });
  assert.equal(checkSlot(plan, Date.parse('2026-06-10T23:30:00+01:00'), 60, [], NOW), null);
});

test('notice, horizon and past times are refused', () => {
  const plan = schedule({ minNoticeMinutes: 1440, horizonDays: 10 });
  const now = Date.parse('2026-06-01T05:00:00Z');
  assert.equal(checkSlot(plan, Date.parse('2026-06-01T04:00:00Z'), 30, [], now), 'PAST');
  assert.equal(checkSlot(plan, Date.parse('2026-06-01T06:00:00Z'), 30, [], now), 'NOTICE');
  assert.equal(checkSlot(plan, Date.parse('2026-06-12T06:00:00Z'), 30, [], now), 'HORIZON');
});

test('every other week, selected weeks of the month and effective ranges', () => {
  const alternate = schedule({ rules: [rule(1, 380, 600, { effectiveFrom: '2026-06-01', intervalWeeks: 2, effectiveTo: '2026-06-30' })] });
  assert.deepEqual(['2026-06-01', '2026-06-08', '2026-06-15', '2026-06-29', '2026-07-13'].map((date) => dayPlan(alternate, date).windows.length), [1, 0, 1, 1, 0]);
  const selected = schedule({ rules: [rule(1, 380, 600, { weeksOfMonth: [1, 3] })] });
  assert.deepEqual(['2026-06-01', '2026-06-08', '2026-06-15', '2026-06-22'].map((date) => dayPlan(selected, date).windows.length), [1, 0, 1, 0]);
});

test('time off beats custom hours, which beat the weekly pattern', () => {
  const plan = schedule({ overrides: [
    { startDate: '2026-06-10', kind: 'CUSTOM', windows: [{ startMinute: 900, endMinute: 960 }] },
    { startDate: '2026-06-11', endDate: '2026-06-12', kind: 'HOLIDAY' },
    { startDate: '2026-06-10', kind: 'TIME_OFF' },
    { startDate: '2026-06-13', kind: 'CUSTOM', windows: [{ startMinute: 900, endMinute: 960 }] },
  ] });
  assert.deepEqual(['2026-06-09', '2026-06-10', '2026-06-12', '2026-06-13'].map((date) => dayPlan(plan, date).kind), ['WEEKLY', 'TIME_OFF', 'HOLIDAY', 'CUSTOM']);
  assert.equal(dayPlan(plan, '2026-06-13').windows[0].startMinute, 900);
});

test('invalid schedules are rejected', () => {
  assert.throws(() => schedule({ timeZone: 'Mars/Base' }));
  assert.throws(() => schedule({ rules: [rule(1, 600, 600)] }));
  assert.throws(() => schedule({ rules: [rule(1, 380.5, 600)] }));
  assert.throws(() => schedule({ overrides: [{ startDate: '2026-02-30', kind: 'TIME_OFF' }] }));
});

const twoWindows = (zone = 'Asia/Kolkata', extra = {}) => schedule({
  timeZone: zone,
  rules: [0, 1, 2, 3, 4, 5, 6].flatMap((day) => [rule(day, 360, 720), rule(day, 840, 1080)]),
  startIntervalMinutes: 60,
  ...extra,
});
const local = (value, zone = 'Asia/Kolkata') => new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(value);

test('two windows on one weekday offer slots in each and none in the gap', () => {
  const plan = twoWindows();
  assert.deepEqual(dayPlan(plan, '2026-06-10').windows, [{ startMinute: 360, endMinute: 720 }, { startMinute: 840, endMinute: 1080 }]);
  const day = Date.parse('2026-06-10T00:00:00+05:30');
  const slots = slotsBetween(plan, day, day + 86400000, 60, [], NOW);
  assert.deepEqual(slots.map((start) => local(start)), ['06:00', '07:00', '08:00', '09:00', '10:00', '11:00', '14:00', '15:00', '16:00', '17:00']);
});

test('a session cannot start in, or straddle, the gap between windows', () => {
  const plan = twoWindows();
  const at = (time) => Date.parse(`2026-06-10T${time}:00+05:30`);
  assert.equal(checkSlot(plan, at('11:00'), 60, [], NOW), null);
  assert.equal(checkSlot(plan, at('11:30'), 60, [], NOW), 'OUTSIDE_AVAILABILITY');
  assert.equal(checkSlot(plan, at('13:00'), 60, [], NOW), 'OUTSIDE_AVAILABILITY');
  assert.equal(checkSlot(plan, at('14:00'), 60, [], NOW), null);
  assert.equal(checkSlot(plan, at('17:00'), 60, [], NOW), null);
  assert.equal(checkSlot(plan, at('17:30'), 60, [], NOW), 'OUTSIDE_AVAILABILITY');
  assert.equal(checkSlot(plan, at('05:00'), 60, [], NOW), 'OUTSIDE_AVAILABILITY');
});

test('overlapping windows act as one longer window with no duplicate slots', () => {
  const plan = schedule({ timeZone: 'Asia/Kolkata', rules: [rule(3, 540, 780), rule(3, 660, 900)], startIntervalMinutes: 60 });
  const day = Date.parse('2026-06-10T00:00:00+05:30');
  const slots = slotsBetween(plan, day, day + 86400000, 60, [], NOW);
  assert.deepEqual(slots.map((start) => local(start)), ['09:00', '10:00', '11:00', '12:00', '13:00', '14:00']);
  assert.equal(new Set(slots).size, slots.length);
  assert.equal(checkSlot(plan, Date.parse('2026-06-10T12:30:00+05:30'), 90, [], NOW), null);
});

test('a booking in one window leaves the other window open', () => {
  const plan = twoWindows('Asia/Kolkata', { bufferAfterMinutes: 10 });
  const at = (time) => Date.parse(`2026-06-10T${time}:00+05:30`);
  const busy = [{ start: at('10:00'), end: at('11:00') }];
  const day = Date.parse('2026-06-10T00:00:00+05:30');
  const slots = slotsBetween(plan, day, day + 86400000, 50, busy, NOW).map((start) => local(start));
  assert.ok(!slots.includes('10:00'));
  assert.ok(slots.includes('14:00') && slots.includes('17:00'));
  assert.equal(checkSlot(plan, at('11:00'), 50, busy, NOW), 'BUSY');
  assert.equal(checkSlot(plan, at('14:00'), 50, busy, NOW), null);
});

test('time off removes every window that day and custom hours replace them', () => {
  const off = twoWindows('Asia/Kolkata', { overrides: [{ startDate: '2026-06-10', kind: 'TIME_OFF' }] });
  const custom = twoWindows('Asia/Kolkata', { overrides: [{ startDate: '2026-06-10', kind: 'CUSTOM', windows: [{ startMinute: 600, endMinute: 660 }] }] });
  const day = Date.parse('2026-06-10T00:00:00+05:30');
  assert.deepEqual(slotsBetween(off, day, day + 86400000, 60, [], NOW), []);
  assert.deepEqual(slotsBetween(custom, day, day + 86400000, 60, [], NOW).map((start) => local(start)), ['10:00']);
  const next = Date.parse('2026-06-11T00:00:00+05:30');
  assert.equal(slotsBetween(off, next, next + 86400000, 60, [], NOW).length, 10);
});

test('windows follow the practitioner timezone, whoever is looking', () => {
  const kolkata = zonedToUtc('2026-06-10', 360, 'Asia/Kolkata');
  const newYork = zonedToUtc('2026-06-10', 360, 'America/New_York');
  assert.equal(iso(kolkata), '2026-06-10T00:30:00.000Z');
  assert.equal(iso(newYork), '2026-06-10T10:00:00.000Z');
  const plan = twoWindows('America/New_York');
  assert.equal(checkSlot(plan, newYork, 60, [], NOW), null);
  assert.equal(checkSlot(plan, kolkata, 60, [], NOW), 'OUTSIDE_AVAILABILITY');
  assert.equal(local(newYork, 'Asia/Kolkata'), '15:30');
});

test('many windows are accepted and bad ones rejected', () => {
  assert.doesNotThrow(() => twoWindows());
  assert.throws(() => parseSchedule({ timeZone: 'Asia/Kolkata', rules: [rule(1, 720, 360)], overrides: [] }));
  assert.throws(() => parseSchedule({ timeZone: 'Asia/Nowhere', rules: [], overrides: [] }));
});
