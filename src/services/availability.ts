export type Window = { startMinute: number; endMinute: number };

export type Rule = Window & {
  weekday: number;
  effectiveFrom: string;
  effectiveTo: string | null;
  intervalWeeks: number;
  weeksOfMonth: number[];
};

export type Override = {
  startDate: string;
  endDate: string;
  kind: "TIME_OFF" | "HOLIDAY" | "CUSTOM";
  windows: Window[];
  note: string | null;
};

export type Schedule = {
  timeZone: string;
  bufferBeforeMinutes: number;
  bufferAfterMinutes: number;
  minNoticeMinutes: number;
  horizonDays: number;
  startIntervalMinutes: number | null;
  rules: Rule[];
  overrides: Override[];
};

export type Interval = { start: number; end: number };

export type SlotProblem = "PAST" | "NOTICE" | "HORIZON" | "OUTSIDE_AVAILABILITY" | "BUSY";

const MINUTE = 60000;
const DAY = 86400000;

export class ScheduleError extends Error {}

const fail = (message: string): never => {
  throw new ScheduleError(message);
};

export function isTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || !value) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function wallClock(instant: number, timeZone: string) {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(timeZone, formatter);
  }
  const parts: Record<string, number> = {};
  for (const part of formatter.formatToParts(new Date(instant))) {
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  }
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
}

const dayNumber = (date: string) => Math.floor(Date.parse(`${date}T00:00:00Z`) / DAY);
const dateFromDay = (day: number) => new Date(day * DAY).toISOString().slice(0, 10);

export const addDays = (date: string, days: number) => dateFromDay(dayNumber(date) + days);

export const localDate = (instant: number, timeZone: string) =>
  new Date(wallClock(instant, timeZone)).toISOString().slice(0, 10);

export function isDate(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && dateFromDay(dayNumber(value)) === value;
}

export function zonedToUtc(date: string, minute: number, timeZone: string, edge: "exact" | "start" | "end" = "exact") {
  const target = dayNumber(date) * DAY + minute * MINUTE;
  const offsets = new Set([-DAY, 0, DAY].map((shift) => wallClock(target + shift, timeZone) - (target + shift)));
  const candidates = [...offsets].map((offset) => target - offset).filter((value) => wallClock(value, timeZone) === target);
  if (candidates.length) return edge === "end" ? Math.max(...candidates) : Math.min(...candidates);
  if (edge === "exact") return null;
  const guesses = [...offsets].map((offset) => target - offset);
  let low = Math.min(...guesses);
  let high = Math.max(...guesses);
  while (high - low > MINUTE) {
    const middle = low + Math.floor((high - low) / 2 / MINUTE) * MINUTE;
    if (wallClock(middle, timeZone) < target) low = middle;
    else high = middle;
  }
  return high;
}

function ruleApplies(rule: Rule, date: string) {
  const day = dayNumber(date);
  const weekday = new Date(day * DAY).getUTCDay();
  if (weekday !== rule.weekday || date < rule.effectiveFrom) return false;
  if (rule.effectiveTo && date > rule.effectiveTo) return false;
  const from = dayNumber(rule.effectiveFrom);
  const weekStart = (value: number) => value - new Date(value * DAY).getUTCDay();
  if (((weekStart(day) - weekStart(from)) / 7) % rule.intervalWeeks !== 0) return false;
  return !rule.weeksOfMonth.length || rule.weeksOfMonth.includes(Math.ceil(Number(date.slice(8)) / 7));
}

export function dayPlan(schedule: Schedule, date: string): { kind: "WEEKLY" | "CUSTOM" | "TIME_OFF" | "HOLIDAY"; windows: Window[]; note: string | null } {
  const matching = schedule.overrides.filter((item) => date >= item.startDate && date <= item.endDate);
  const closed = matching.find((item) => item.kind !== "CUSTOM");
  if (closed) return { kind: closed.kind, windows: [], note: closed.note };
  if (matching.length) {
    return { kind: "CUSTOM", windows: sortWindows(matching.flatMap((item) => item.windows)), note: matching[0].note };
  }
  return { kind: "WEEKLY", windows: sortWindows(schedule.rules.filter((rule) => ruleApplies(rule, date))), note: null };
}

const sortWindows = (windows: Window[]) =>
  windows.map(({ startMinute, endMinute }) => ({ startMinute, endMinute })).sort((a, b) => a.startMinute - b.startMinute);

export function merge(intervals: Interval[]) {
  const result: Interval[] = [];
  for (const item of [...intervals].sort((a, b) => a.start - b.start)) {
    const last = result[result.length - 1];
    if (last && item.start <= last.end) last.end = Math.max(last.end, item.end);
    else result.push({ ...item });
  }
  return result;
}

function openIntervals(schedule: Schedule, dates: string[]) {
  return merge(dates.flatMap((date) => dayPlan(schedule, date).windows
    .map((window) => ({
      start: zonedToUtc(date, window.startMinute, schedule.timeZone, "start"),
      end: zonedToUtc(date, window.endMinute, schedule.timeZone, "end"),
    }))
    .filter((item) => item.end > item.start)));
}

export function overlapsBusy(schedule: Pick<Schedule, "bufferBeforeMinutes" | "bufferAfterMinutes">, start: number, end: number, busy: Interval[]) {
  const before = schedule.bufferBeforeMinutes * MINUTE;
  const after = schedule.bufferAfterMinutes * MINUTE;
  return busy.some((item) => start - before < item.end + after && end + after > item.start - before);
}

export function isTimeOff(schedule: Schedule, start: number, end: number) {
  const dates = [localDate(start, schedule.timeZone), localDate(end - 1, schedule.timeZone)];
  return dates.some((date) => ["TIME_OFF", "HOLIDAY"].includes(dayPlan(schedule, date).kind));
}

export function checkSlot(schedule: Schedule, start: number, durationMinutes: number, busy: Interval[], now = Date.now()): SlotProblem | null {
  if (start % MINUTE !== 0) return "OUTSIDE_AVAILABILITY";
  if (start <= now) return "PAST";
  if (start < now + schedule.minNoticeMinutes * MINUTE) return "NOTICE";
  const date = localDate(start, schedule.timeZone);
  if (date > addDays(localDate(now, schedule.timeZone), schedule.horizonDays)) return "HORIZON";
  const end = start + durationMinutes * MINUTE;
  const open = openIntervals(schedule, [addDays(date, -1), date, addDays(date, 1)]);
  if (!open.some((item) => start >= item.start && end <= item.end)) return "OUTSIDE_AVAILABILITY";
  return overlapsBusy(schedule, start, end, busy) ? "BUSY" : null;
}

export function slotsBetween(schedule: Schedule, from: number, to: number, durationMinutes: number, busy: Interval[], now = Date.now()) {
  const step = schedule.startIntervalMinutes || durationMinutes + schedule.bufferBeforeMinutes + schedule.bufferAfterMinutes;
  const last = addDays(localDate(to, schedule.timeZone), 1);
  const found = new Set<number>();
  for (let date = addDays(localDate(from, schedule.timeZone), -1); date <= last; date = addDays(date, 1)) {
    for (const window of dayPlan(schedule, date).windows) {
      for (let minute = window.startMinute; minute < window.endMinute; minute += step) {
        const start = zonedToUtc(date, minute, schedule.timeZone);
        if (start === null || start < from || start >= to) continue;
        if (!checkSlot(schedule, start, durationMinutes, busy, now)) found.add(start);
      }
    }
  }
  return [...found].sort((a, b) => a - b);
}

function integer(value: unknown, min: number, max: number, label: string) {
  const number = Number(value);
  if (value === "" || value === null || !Number.isInteger(number) || number < min || number > max) {
    fail(`${label} must be a whole number from ${min} to ${max}.`);
  }
  return number;
}

function parseWindow(value: any): Window {
  const startMinute = integer(value?.startMinute, 0, 1439, "Start time");
  const endMinute = integer(value?.endMinute, 1, 1440, "End time");
  if (endMinute <= startMinute) fail("Each time window must end after it starts.");
  return { startMinute, endMinute };
}

function list(value: unknown, max: number, label: string): any[] {
  if (!Array.isArray(value) || value.length > max) fail(`${label} must be a list of at most ${max} entries.`);
  return value as any[];
}

export function parseSchedule(input: any): Schedule {
  if (!isTimeZone(input?.timeZone)) fail("Choose a valid timezone.");
  const rules: Rule[] = list(input.rules, 100, "Weekly availability").map((item) => {
    if (!isDate(item?.effectiveFrom)) fail("Each weekly window needs a start date.");
    const effectiveTo = item.effectiveTo || null;
    if (effectiveTo && (!isDate(effectiveTo) || effectiveTo < item.effectiveFrom)) fail("A weekly window cannot end before it starts.");
    const weeks = list(item.weeksOfMonth || [], 5, "Weeks of the month").map((week) => integer(week, 1, 5, "Week of the month"));
    return {
      ...parseWindow(item),
      weekday: integer(item.weekday, 0, 6, "Weekday"),
      effectiveFrom: item.effectiveFrom,
      effectiveTo,
      intervalWeeks: integer(item.intervalWeeks ?? 1, 1, 12, "Repeat every"),
      weeksOfMonth: [...new Set(weeks)].sort(),
    };
  });
  const overrides: Override[] = list(input.overrides || [], 200, "Date exceptions").map((item) => {
    if (!isDate(item?.startDate)) fail("Each date exception needs a start date.");
    const endDate = item.endDate || item.startDate;
    if (!isDate(endDate) || endDate < item.startDate) fail("A date exception cannot end before it starts.");
    if (!["TIME_OFF", "HOLIDAY", "CUSTOM"].includes(item.kind)) fail("Choose a type for each date exception.");
    const windows = item.kind === "CUSTOM" ? list(item.windows, 12, "Custom hours").map(parseWindow) : [];
    if (item.kind === "CUSTOM" && !windows.length) fail("Add at least one time window for custom hours.");
    const note = typeof item.note === "string" ? item.note.trim().slice(0, 120) || null : null;
    return { startDate: item.startDate, endDate, kind: item.kind, windows, note };
  });
  const interval = input.startIntervalMinutes;
  return {
    timeZone: input.timeZone,
    bufferBeforeMinutes: integer(input.bufferBeforeMinutes ?? 0, 0, 240, "Buffer before"),
    bufferAfterMinutes: integer(input.bufferAfterMinutes ?? 0, 0, 240, "Buffer after"),
    minNoticeMinutes: integer(input.minNoticeMinutes ?? 120, 0, 43200, "Minimum notice"),
    horizonDays: integer(input.horizonDays ?? 60, 1, 365, "Booking horizon"),
    startIntervalMinutes: interval === null || interval === undefined || interval === "" ? null : integer(interval, 1, 720, "Start interval"),
    rules,
    overrides,
  };
}
