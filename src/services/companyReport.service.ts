import PDFDocument from "pdfkit";
import { fail, DAY } from "../controllers/superadmin/shared";
import { calculateWorkRestSummary } from "../utils/mlcCompliance";
import { MIN_GROUP } from "./fleetcare.service";
import { prisma } from "./platform.service";

export const RANGES = ["yesterday", "this_week", "this_month", "last_month", "last_3_months", "last_6_months", "custom"] as const;
export type RangeKey = (typeof RANGES)[number];

export type Period = { key: RangeKey; label: string; from: Date; to: Date; previousFrom: Date; previousTo: Date };

const startOfDay = (date: Date) => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
const startOfMonth = (date: Date) => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
const addMonths = (date: Date, months: number) => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));

export function periodOf(query: any, now = new Date()): Period {
  const raw = String(query?.range || "this_month").trim().toLowerCase();
  const key = (RANGES as readonly string[]).includes(raw) ? (raw as RangeKey) : fail(422, "INVALID_VALUE", `Range must be one of ${RANGES.join(", ")}.`);
  const today = startOfDay(now);
  const tomorrow = new Date(today.getTime() + DAY);
  let from = today;
  let to = tomorrow;
  let label = "";
  let previousFrom: Date;
  let previousTo: Date;
  if (key === "yesterday") {
    from = new Date(today.getTime() - DAY); to = today; label = "Yesterday";
  } else if (key === "this_week") {
    const weekday = (today.getUTCDay() + 6) % 7;
    from = new Date(today.getTime() - weekday * DAY); to = tomorrow; label = "This week";
  } else if (key === "this_month") {
    from = startOfMonth(today); to = tomorrow; label = "This month";
  } else if (key === "last_month") {
    from = addMonths(startOfMonth(today), -1); to = startOfMonth(today); label = "Last month";
  } else if (key === "last_3_months") {
    from = new Date(tomorrow.getTime() - 90 * DAY); to = tomorrow; label = "Last 3 months";
  } else if (key === "last_6_months") {
    from = new Date(tomorrow.getTime() - 180 * DAY); to = tomorrow; label = "Last 6 months";
  } else {
    const a = new Date(String(query?.from || ""));
    const b = new Date(String(query?.to || ""));
    if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) fail(422, "INVALID_DATE", "Custom range needs valid from and to dates.");
    from = startOfDay(a); to = new Date(startOfDay(b).getTime() + DAY); label = "Custom range";
    if (to <= from) fail(422, "INVALID_DATE", "The end date must be on or after the start date.");
    if (to.getTime() - from.getTime() > 400 * DAY) fail(422, "INVALID_DATE", "Choose a range of up to 400 days.");
  }
  if (key === "this_month") {
    previousFrom = addMonths(from, -1); previousTo = from;
  } else if (key === "last_month") {
    previousFrom = addMonths(from, -1); previousTo = from;
  } else {
    const span = to.getTime() - from.getTime();
    previousFrom = new Date(from.getTime() - span); previousTo = from;
  }
  return { key, label, from, to, previousFrom, previousTo };
}

export function monthPeriod(value: unknown): Period {
  const match = /^(\d{4})-(\d{2})$/.exec(String(value || ""));
  const month = match ? Number(match[2]) : 0;
  if (!match || month < 1 || month > 12) return fail(422, "INVALID_VALUE", "Report period must look like 2026-11.");
  const from = new Date(Date.UTC(Number(match[1]), month - 1, 1));
  const to = addMonths(from, 1);
  if (from.getTime() >= startOfMonth(new Date()).getTime()) return fail(404, "NOT_FOUND", "That report is not available yet.");
  return { key: "custom", label: monthName(from), from, to, previousFrom: addMonths(from, -1), previousTo: from };
}

export const monthKey = (date: Date) => `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const monthName = (date: Date) => `${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;

const MOOD_LABELS = ["Very low", "Low", "Okay", "Good", "Great"];
const ENERGY_LABELS = ["Very low", "Low", "Moderate", "Energized", "Full of energy"];
const STRESS_LABELS = ["Calm", "Slightly stressed", "Moderately stressed", "Very stressed", "Overwhelmed"];

const CONCERNS: { key: string; label: string; words: RegExp }[] = [
  { key: "HOMESICKNESS", label: "Homesickness and loneliness", words: /homesick|lonel|miss(ing)? (home|family)|isolat/i },
  { key: "STRESS_WORKLOAD", label: "Stress and workload", words: /stress|workload|overwhelm|pressure|anxi|burn/i },
  { key: "SLEEP_FATIGUE", label: "Sleep and fatigue", words: /sleep|tired|fatigue|exhaust|insomn|drowsy/i },
  { key: "FAMILY", label: "Family and relationships", words: /family|relationship|partner|spouse|kids|child|marriage/i },
];

const percent = (part: number, whole: number) => (whole ? Math.round((part / whole) * 1000) / 10 : 0);
const average = (values: number[]) => (values.length ? Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 100) / 100 : null);
const band = (value: number | null, high = 3.5, low = 2.5) => (value === null ? null : value >= high ? "Good" : value >= low ? "Moderate" : "Low");
const percentBand = (value: number | null) => (value === null ? null : value >= 70 ? "Good" : value >= 40 ? "Needs attention" : "Poor");

type Log = { userId: string; moodScore: number | null; energyLevel: number | null; stressLevel: number | null; hoursOfSleep: number | null; feelings: string[]; additionalThoughts: string | null; loggedAt: Date };

function distribution(scores: number[], labels: string[]) {
  const bins = labels.map((label, index) => ({ key: index + 1, label, count: scores.filter((score) => score === index + 1).length, percent: 0 }));
  for (const item of bins) item.percent = percent(item.count, scores.length);
  const top = bins.reduce((best, item) => (item.count > best.count ? item : best), bins[0]);
  return { bins, headline: scores.length ? { label: top.label, percent: top.percent } : null };
}

function bucketKey(date: Date, mode: "day" | "week" | "month") {
  if (mode === "day") return startOfDay(date).toISOString().slice(0, 10);
  if (mode === "month") return startOfMonth(date).toISOString().slice(0, 10);
  const day = startOfDay(date);
  return new Date(day.getTime() - ((day.getUTCDay() + 6) % 7) * DAY).toISOString().slice(0, 10);
}

const bucketMode = (from: Date, to: Date) => {
  const days = (to.getTime() - from.getTime()) / DAY;
  return days <= 14 ? "day" : days <= 120 ? "week" : "month";
};

const dayOutcome = (blocks: string[]) => {
  const summary = calculateWorkRestSummary(blocks);
  const recorded = summary.unrecordedHours <= 12;
  return { recorded, work: summary.hoursWorked, rest: summary.restHours, violation: recorded && (summary.restHours < 10 || summary.hoursWorked > 14) };
};

async function memberIds(companyId: string) {
  return (await prisma.user.findMany({ where: { companyId, status: { not: "REMOVED" } }, select: { id: true } })).map((item) => item.id);
}

async function measure(ids: string[], from: Date, to: Date) {
  const [logs, days, sessions] = await Promise.all([
    ids.length
      ? prisma.moodLog.findMany({ where: { userId: { in: ids }, loggedAt: { gte: from, lt: to } }, select: { userId: true, moodScore: true, energyLevel: true, stressLevel: true, hoursOfSleep: true, feelings: true, additionalThoughts: true, loggedAt: true }, take: 100000 })
      : Promise.resolve([] as Log[]),
    ids.length
      ? prisma.dailyWorkHours.findMany({ where: { userId: { in: ids }, date: { gte: from, lt: to } }, select: { userId: true, date: true, statusBlocks: true }, take: 100000 })
      : Promise.resolve([]),
    ids.length ? prisma.appointment.findMany({ where: { userId: { in: ids }, status: "COMPLETED", scheduledStart: { gte: from, lt: to } }, select: { userId: true } }) : Promise.resolve([]),
  ]);
  const participants = new Set(logs.map((item) => item.userId)).size;
  const score = (read: (log: Log) => number | null) => logs.map(read).filter((value): value is number => typeof value === "number");
  const mood = score((log) => log.moodScore);
  const energy = score((log) => log.energyLevel);
  const stress = score((log) => log.stressLevel);
  const sleep = score((log) => log.hoursOfSleep);
  const outcomes = days.map((day) => ({ ...dayOutcome(day.statusBlocks), userId: day.userId, date: day.date })).filter((item) => item.recorded);
  const restPeople = new Set(outcomes.map((item) => item.userId)).size;
  const concerned = new Map<string, Set<string>>();
  for (const log of logs) {
    const haystack = `${log.feelings.join(" ")} ${log.additionalThoughts || ""}`;
    for (const concern of CONCERNS) if (concern.words.test(haystack)) concerned.set(concern.key, (concerned.get(concern.key) || new Set()).add(log.userId));
  }
  return { logs, participants, mood, energy, stress, sleep, outcomes, restPeople, concerned, sessions };
}

type Measure = Awaited<ReturnType<typeof measure>>;

function summarise(data: Measure) {
  const moodAverage = average(data.mood);
  const energyAverage = average(data.energy);
  const stressAverage = average(data.stress);
  const sleepGood = data.sleep.length ? percent(data.sleep.filter((hours) => hours >= 7).length, data.sleep.length) : null;
  const physical = data.energy.length ? percent(data.energy.filter((value) => value >= 3).length, data.energy.length) : null;
  const compliant = data.outcomes.length ? percent(data.outcomes.filter((item) => !item.violation).length, data.outcomes.length) : null;
  return {
    moodAverage, energyAverage, stressAverage, sleepGood, physical, compliant,
    positiveMood: data.mood.length ? percent(data.mood.filter((value) => value >= 4).length, data.mood.length) : null,
    highEnergy: data.energy.length ? percent(data.energy.filter((value) => value >= 4).length, data.energy.length) : null,
    lowStress: data.stress.length ? percent(data.stress.filter((value) => value <= 2).length, data.stress.length) : null,
    violations: data.outcomes.filter((item) => item.violation).length,
    averageWork: average(data.outcomes.map((item) => item.work)),
    averageRest: average(data.outcomes.map((item) => item.rest)),
    sessions: data.sessions.length,
    supported: new Set(data.sessions.map((item) => item.userId)).size,
  };
}

export async function wellbeingReport(companyId: string, period: Period, scope: "overview" | "report" = "overview") {
  const ids = await memberIds(companyId);
  const [current, previous] = await Promise.all([measure(ids, period.from, period.to), measure(ids, period.previousFrom, period.previousTo)]);
  const hidden = current.participants < MIN_GROUP;
  const restHidden = current.restPeople < MIN_GROUP;
  const now = summarise(current);
  const before = summarise(previous);
  const previousHidden = previous.participants < MIN_GROUP;
  const previousRestHidden = previous.restPeople < MIN_GROUP;

  const mode = bucketMode(period.from, period.to);
  const buckets = new Map<string, { users: Set<string>; mood: number[]; energy: number[]; stress: number[] }>();
  for (const log of current.logs) {
    const key = bucketKey(log.loggedAt, mode);
    const bucket = buckets.get(key) || { users: new Set<string>(), mood: [], energy: [], stress: [] };
    bucket.users.add(log.userId);
    if (log.moodScore) bucket.mood.push(log.moodScore);
    if (log.energyLevel) bucket.energy.push(log.energyLevel);
    if (log.stressLevel) bucket.stress.push(log.stressLevel);
    buckets.set(key, bucket);
  }
  const trends = hidden ? [] : [...buckets.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, bucket]) => {
    const shown = bucket.users.size >= MIN_GROUP;
    const pct = (values: number[]) => (shown && values.length ? Math.round(((average(values) as number) / 5) * 1000) / 10 : null);
    return { date, mood: pct(bucket.mood), energy: pct(bucket.energy), stress: pct(bucket.stress) };
  });
  const restBuckets = new Map<string, { users: Set<string>; total: number; ok: number }>();
  for (const item of current.outcomes) {
    const key = bucketKey(item.date, mode);
    const bucket = restBuckets.get(key) || { users: new Set<string>(), total: 0, ok: 0 };
    bucket.users.add(item.userId); bucket.total += 1; if (!item.violation) bucket.ok += 1;
    restBuckets.set(key, bucket);
  }
  const complianceTrend = restHidden ? [] : [...restBuckets.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, bucket]) => ({ date, percent: bucket.users.size >= MIN_GROUP ? percent(bucket.ok, bucket.total) : null }));

  const concerns = hidden ? [] : CONCERNS.map((item) => ({ key: item.key, label: item.label, percent: percent(current.concerned.get(item.key)?.size || 0, current.participants) })).sort((a, b) => b.percent - a.percent);
  const pick = <T,>(value: T, off: boolean) => (off ? null : value);
  const change = (a: number | null, b: number | null, unit: string) => (a === null || b === null ? null : { value: Math.round((a - b) * 10) / 10, unit });
  const row = (key: string, measureName: string, a: number | null, b: number | null, unit: string, restOnly = false) => {
    const nowHidden = restOnly ? restHidden : hidden;
    const beforeHidden = restOnly ? previousRestHidden : previousHidden;
    const thisPeriod = nowHidden ? null : a;
    const previousPeriod = beforeHidden ? null : b;
    return { key, measure: measureName, thisPeriod, previousPeriod, unit, change: change(thisPeriod, previousPeriod, unit === "%" ? "pts" : unit) };
  };

  const summary = {
    period: { key: period.key, label: period.label, from: period.from, to: period.to, previousFrom: period.previousFrom, previousTo: period.previousTo },
    minimumGroup: MIN_GROUP,
    suppressed: { wellbeing: hidden, workRest: restHidden },
    kpis: {
      checkInParticipants: current.participants,
      moodLevel: { value: pick(now.moodAverage, hidden), outOf: 5, label: hidden ? null : band(now.moodAverage) },
      energyLevel: { value: pick(now.energyAverage, hidden), outOf: 5, label: hidden ? null : band(now.energyAverage) },
      stressLevel: { value: pick(now.stressAverage, hidden), outOf: 5, label: hidden || now.stressAverage === null ? null : now.stressAverage >= 3.5 ? "High" : now.stressAverage >= 2.5 ? "Moderate" : "Low" },
      sleepRecovery: { percent: pick(now.sleepGood, hidden), label: hidden ? null : percentBand(now.sleepGood) },
      physicalWellbeing: { percent: pick(now.physical, hidden), label: hidden ? null : percentBand(now.physical) },
      workRestComplianceRate: pick(now.compliant, restHidden),
    },
    mental: hidden ? null : {
      mood: distribution(current.mood, MOOD_LABELS),
      energy: distribution(current.energy, ENERGY_LABELS),
      stress: distribution([...current.stress].map((value) => 6 - value), STRESS_LABELS.slice().reverse()),
    },
    trends,
    concerns,
    workRest: restHidden ? null : { recordedViolations: now.violations, averageDailyWorkHours: now.averageWork, averageDailyRestHours: now.averageRest, complianceTrend },
    performance: [
      row("POSITIVE_MOOD", "Positive mood", now.positiveMood, before.positiveMood, "%"),
      row("HIGH_ENERGY", "High energy", now.highEnergy, before.highEnergy, "%"),
      row("LOW_STRESS", "Low stress", now.lowStress, before.lowStress, "%"),
      row("GOOD_SLEEP", "Good sleep or better", now.sleepGood, before.sleepGood, "%"),
      row("PHYSICALLY_WELL", "Feeling physically well", now.physical, before.physical, "%"),
      row("WORK_REST_COMPLIANCE", "Work-rest compliance", now.compliant, before.compliant, "%", true),
      row("VIOLATIONS", "Recorded violations", now.violations, before.violations, "", true),
      row("AVERAGE_REST", "Average daily rest", now.averageRest, before.averageRest, "hrs", true),
      row("SESSIONS", "Wellbeing sessions", now.sessions, before.sessions, "", false),
      row("SUPPORTED", "Seafarers accessing support", now.supported, before.supported, "", false),
    ],
  };
  if (scope === "overview") return { ...summary, performance: undefined };
  return summary;
}

export function reportHistory(company: { startDate: Date; createdAt: Date }, query: any, now = new Date()) {
  const first = startOfMonth(company.startDate < company.createdAt ? company.startDate : company.createdAt);
  const last = startOfMonth(now);
  const year = Number(query?.year) || null;
  const month = Number(query?.month) || null;
  const rows: { key: string; name: string; title: string; from: Date; to: Date }[] = [];
  for (let cursor = addMonths(last, -1); cursor >= first; cursor = addMonths(cursor, -1)) {
    if (year && cursor.getUTCFullYear() !== year) continue;
    if (month && cursor.getUTCMonth() + 1 !== month) continue;
    rows.push({ key: monthKey(cursor), name: monthName(cursor), title: "Fleet wellbeing report", from: cursor, to: addMonths(cursor, 1) });
    if (rows.length >= 60) break;
  }
  return rows;
}

const show = (value: number | string | null | undefined, suffix = "") => (value === null || value === undefined ? "Hidden (small group)" : `${value}${suffix}`);

export function writeReportPdf(res: import("express").Response, company: { name: string }, report: Awaited<ReturnType<typeof wellbeingReport>>, fileName: string) {
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="${fileName}.pdf"`);
  res.setHeader("Access-Control-Expose-Headers", "Content-Disposition");
  const doc = new PDFDocument({ size: "A4", margin: 50 });
  doc.pipe(res);
  const day = (date: Date) => date.toISOString().slice(0, 10);
  doc.fontSize(20).text("Fleet wellbeing report");
  doc.fontSize(11).text(company.name).text(`${report.period.label}: ${day(report.period.from)} to ${day(new Date(report.period.to.getTime() - DAY))}`);
  doc.moveDown().fontSize(9).fillColor("#555").text(`Figures from fewer than ${report.minimumGroup} people are hidden. No names or individual answers appear in this report.`).fillColor("#000");
  doc.moveDown().fontSize(13).text("Summary").fontSize(10);
  const k = report.kpis;
  for (const [label, value] of [
    ["Check-in participants", show(k.checkInParticipants)],
    ["Mood level", show(k.moodLevel.value, "/5")],
    ["Energy level", show(k.energyLevel.value, "/5")],
    ["Stress level", show(k.stressLevel.value, "/5")],
    ["Sleep and recovery", show(k.sleepRecovery.percent, "%")],
    ["Physical wellbeing", show(k.physicalWellbeing.percent, "%")],
    ["Work-rest compliance", show(k.workRestComplianceRate, "%")],
  ]) doc.text(`${label}: ${value}`);
  if (report.mental) {
    for (const [title, data] of [["Mood distribution", report.mental.mood], ["Energy levels", report.mental.energy], ["Stress levels", report.mental.stress]] as const) {
      doc.moveDown().fontSize(13).text(title).fontSize(10);
      for (const item of data.bins) doc.text(`${item.label}: ${item.percent}%`);
    }
  }
  if (report.concerns.length) {
    doc.moveDown().fontSize(13).text("Common mental wellbeing concerns").fontSize(10);
    for (const item of report.concerns) doc.text(`${item.label}: ${item.percent}%`);
  }
  if (report.performance) {
    doc.moveDown().fontSize(13).text("Wellbeing performance summary").fontSize(10);
    for (const item of report.performance) {
      const changeText = item.change ? `${item.change.value > 0 ? "+" : ""}${item.change.value} ${item.change.unit}`.trim() : "n/a";
      doc.text(`${item.measure}: ${show(item.thisPeriod, item.unit === "%" ? "%" : "")} (previous ${show(item.previousPeriod, item.unit === "%" ? "%" : "")}, change ${changeText})`);
    }
  }
  doc.end();
}
