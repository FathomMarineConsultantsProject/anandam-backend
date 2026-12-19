import { isTimeZone } from "../../services/availability";
import { ONLINE_WINDOW_MS } from "../../services/presence.service";
import { prisma } from "../../services/platform.service";
import { handled } from "../../utils/handled";
import { DAY, fail, oneOf } from "./shared";
import { consultationStatus } from "./bookings";
import { revenueSources, tokenTotals } from "./money";
import { userTypeWhere } from "./people";

const HOUR = 3600000;
const PERIODS = ["TODAY", "YESTERDAY", "WEEK", "MONTH", "CUSTOM"] as const;

async function liveNow() {
  const now = new Date();
  const online = await prisma.userPresence.findMany({ where: { lastSeenAt: { gte: new Date(now.getTime() - ONLINE_WINDOW_MS) } }, select: { userId: true } });
  const ids = online.map((item) => item.userId);
  const [seafarers, ships, sessions, families] = await Promise.all([
    prisma.user.count({ where: { id: { in: ids }, ...userTypeWhere("SEAFARER") } }),
    prisma.user.findMany({ where: { id: { in: ids }, vessel: { not: null } }, distinct: ["vessel"], select: { vessel: true } }),
    prisma.appointment.count({ where: { status: "CONFIRMED", scheduledStart: { lte: now }, scheduledEnd: { gte: now } } }),
    prisma.familyMember.findMany({ where: { userId: { in: ids } }, distinct: ["familyId"], select: { familyId: true } }),
  ]);
  return { seafarersOnline: seafarers, shipsConnected: ships.filter((item) => item.vessel?.trim()).length, sessionsInProgress: sessions, familiesBrowsing: families.length };
}

export async function recordLiveSnapshot() {
  const latest = await prisma.liveSnapshot.findFirst({ orderBy: { createdAt: "desc" }, select: { createdAt: true } });
  if (latest && Date.now() - latest.createdAt.getTime() < 5 * 60000) return;
  const { shipsConnected: _ships, ...counts } = await liveNow();
  await prisma.liveSnapshot.create({ data: counts });
  await prisma.liveSnapshot.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 2 * DAY) } } });
}

export const getLive = handled(async (_req, res) => {
  const current = await liveNow();
  const earlier = await prisma.liveSnapshot.findFirst({
    where: { createdAt: { lte: new Date(Date.now() - HOUR), gte: new Date(Date.now() - 2 * HOUR) } },
    orderBy: { createdAt: "desc" },
  });
  await recordLiveSnapshot();
  const change = (key: "seafarersOnline" | "sessionsInProgress" | "familiesBrowsing") => (earlier ? current[key] - earlier[key] : null);
  res.json({
    ...current,
    change: { seafarersOnline: change("seafarersOnline"), sessionsInProgress: change("sessionsInProgress"), familiesBrowsing: change("familiesBrowsing") },
    refreshedAt: new Date(),
  });
});

export const getActivity = handled(async (req, res) => {
  const take = Math.min(50, Math.max(1, Math.floor(Number(req.query.limit) || 10)));
  const order = { createdAt: "desc" as const };
  const [users, completed, reservations, enrolments, companies, events] = await Promise.all([
    prisma.user.findMany({ where: { status: { not: "REMOVED" }, role: { not: "SUPER_ADMIN" } }, orderBy: order, take, select: { id: true, fullName: true, role: true, homeCountry: true, createdAt: true } }),
    prisma.appointment.findMany({ where: { status: "COMPLETED", completedAt: { not: null } }, orderBy: { completedAt: "desc" }, take, select: { id: true, completedAt: true, practitioner: { select: { user: { select: { fullName: true } } } } } }),
    prisma.resortReservation.findMany({ where: { status: { notIn: ["CANCELLED", "NO_SHOW"] } }, orderBy: order, take, select: { id: true, createdAt: true, checkInDate: true, checkOutDate: true, property: { select: { name: true, city: true } } } }),
    prisma.programmeEnrolment.findMany({ where: { status: { not: "CANCELLED" } }, orderBy: order, take, select: { id: true, source: true, targetId: true, createdAt: true } }),
    prisma.company.findMany({ orderBy: order, take, select: { id: true, name: true, plan: true, vessels: true, location: true, createdAt: true } }),
    prisma.activityEvent.findMany({ orderBy: order, take }),
  ]);
  const joiners = await prisma.user.findMany({
    where: { status: { not: "REMOVED" }, companyId: { not: null }, companyJoinedAt: { not: null } },
    orderBy: { companyJoinedAt: "desc" }, take, select: { id: true, fullName: true, homeCountry: true, companyId: true, companyJoinedAt: true },
  });
  const joinedNames = new Map((await prisma.company.findMany({ where: { id: { in: joiners.map((item) => item.companyId!) } }, select: { id: true, name: true } })).map((item) => [item.id, item.name]));
  const ids = (source: string) => enrolments.filter((item) => item.source === source).map((item) => item.targetId);
  const [programmes, resortEvents] = await Promise.all([
    prisma.programme.findMany({ where: { id: { in: ids("PRACTITIONER") } }, select: { id: true, name: true } }),
    prisma.resortEvent.findMany({ where: { id: { in: ids("RESORT") } }, select: { id: true, name: true } }),
  ]);
  const names = new Map([...programmes, ...resortEvents].map((item) => [item.id, item.name || "a programme"]));
  const rows = [
    ...users.map((item) => item.role === "PRACTITIONER"
      ? { id: `practitioner:${item.id}`, type: "NEW_PRACTITIONER", title: "New practitioner", detail: `${item.fullName} joined Anandüm as a practitioner.`, location: item.homeCountry, at: item.createdAt }
      : { id: `user:${item.id}`, type: "NEW_USER", title: item.role === "RESORT_OWNER" ? "New resort partner" : "New user registration", detail: `${item.fullName} created an account.`, location: item.homeCountry, at: item.createdAt }),
    ...completed.map((item) => ({ id: `consultation:${item.id}`, type: "CONSULTATION_COMPLETED", title: "Consultation completed", detail: `A consultation with ${item.practitioner.user.fullName} was marked completed.`, location: "Online", at: item.completedAt! })),
    ...reservations.map((item) => {
      const nights = Math.max(1, Math.round((item.checkOutDate.getTime() - item.checkInDate.getTime()) / DAY));
      return { id: `resort:${item.id}`, type: "RESORT_BOOKING", title: "Resort booking confirmed", detail: `A ${nights}-night stay was booked at ${item.property.name || "a partner resort"}.`, location: item.property.city, at: item.createdAt };
    }),
    ...enrolments.map((item) => ({ id: `programme:${item.id}`, type: "PROGRAMME_REGISTRATION", title: "Programme registration", detail: `New registration for ${names.get(item.targetId) || "a programme"}.`, location: null, at: item.createdAt })),
    ...companies.map((item) => ({ id: `company:${item.id}`, type: "FLEET_CARE", title: "Fleet Care activated", detail: `${item.name} activated the ${item.plan.toLowerCase()} plan, ${item.vessels} vessels.`, location: item.location, at: item.createdAt })),
    ...joiners.map((item) => ({ id: `joined:${item.id}`, type: "JOINED_COMPANY", title: "Joined a company", detail: `${item.fullName} joined ${joinedNames.get(item.companyId!) || "a company"}.`, location: item.homeCountry, at: item.companyJoinedAt! })),
    ...events.map((item) => ({ id: `event:${item.id}`, type: item.type, title: item.title, detail: item.detail, location: item.location, at: item.createdAt })),
  ].sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, take);
  res.json({ rows });
});

const FEATURES = [
  ["MARKETPLACE", "Marketplace"], ["MOOD", "Mood"], ["DAY", "Day"], ["WORK_REST", "Work & Rest"], ["FITNESS", "Fitness"],
  ["BLOGS_LIBRARY", "Blogs & Library"], ["JOURNAL", "Journal"], ["ASSESSMENTS", "Assessments"], ["AI_TOOLS", "AI wellness tools"], ["COMMUNITY", "Community"],
] as const;

type Activity = { key: string | null; userId: string; at: number };

async function activityBetween(from: Date, to: Date): Promise<Activity[]> {
  const range = { gte: from, lte: to };
  const [enquiries, moods, plans, work, workouts, sessions, journal, attempts, wellbeing, events, enrolments, signIns] = await Promise.all([
    prisma.marketplaceEnquiry.findMany({ where: { createdAt: range }, select: { userId: true, createdAt: true } }),
    prisma.moodLog.findMany({ where: { loggedAt: range }, select: { userId: true, loggedAt: true } }),
    prisma.dailyPlan.findMany({ where: { updatedAt: range }, select: { userId: true, updatedAt: true } }),
    prisma.workSession.findMany({ where: { createdAt: range }, select: { userId: true, createdAt: true } }),
    prisma.workoutLog.findMany({ where: { completedAt: range }, select: { userId: true, completedAt: true } }),
    prisma.fitnessWorkoutSession.findMany({ where: { createdAt: range }, select: { userId: true, createdAt: true } }),
    prisma.journalEntry.findMany({ where: { updatedAt: range }, select: { userId: true, updatedAt: true } }),
    prisma.psychometricAttempt.findMany({ where: { createdAt: range }, select: { userId: true, createdAt: true } }),
    prisma.wellbeingSubmission.findMany({ where: { createdAt: range }, select: { userId: true, createdAt: true } }),
    prisma.activityEvent.findMany({ where: { createdAt: range, userId: { not: null } }, select: { userId: true, featureKey: true, createdAt: true } }),
    prisma.programmeEnrolment.findMany({ where: { createdAt: range }, select: { userId: true, createdAt: true } }),
    prisma.refreshToken.findMany({ where: { createdAt: range }, select: { userId: true, createdAt: true } }),
  ]);
  const of = (key: string | null, rows: { userId: string }[], field: string): Activity[] =>
    rows.map((row: any) => ({ key, userId: row.userId, at: (row[field] as Date).getTime() }));
  return [
    ...of("MARKETPLACE", enquiries, "createdAt"),
    ...of("MARKETPLACE", enrolments, "createdAt"),
    ...of("MOOD", moods, "loggedAt"),
    ...of("DAY", plans, "updatedAt"),
    ...of("WORK_REST", work, "createdAt"),
    ...of("FITNESS", workouts, "completedAt"),
    ...of("FITNESS", sessions, "createdAt"),
    ...of("JOURNAL", journal, "updatedAt"),
    ...of("ASSESSMENTS", attempts, "createdAt"),
    ...of("ASSESSMENTS", wellbeing, "createdAt"),
    ...events.map((row) => ({ key: row.featureKey, userId: row.userId!, at: row.createdAt.getTime() })),
    ...of(null, signIns, "createdAt"),
  ];
}

const distinctUsers = (rows: Activity[]) => new Set(rows.map((row) => row.userId)).size;

function zoneOffset(date: Date, zone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" })
    .formatToParts(date).map((part) => [part.type, Number(part.value)]));
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - Math.floor(date.getTime() / 1000) * 1000;
}

function startOfDay(day: string, zone: string) {
  const utc = new Date(`${day}T00:00:00Z`);
  return new Date(utc.getTime() - zoneOffset(utc, zone));
}

export function periodRange(query: any) {
  const zone = isTimeZone(query.timeZone) ? String(query.timeZone) : "Asia/Kolkata";
  const period = oneOf(query.period, PERIODS, "Period", "MONTH");
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const shift = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
  let first = today;
  let last = today;
  if (period === "YESTERDAY") first = last = shift(today, -1);
  if (period === "WEEK") first = shift(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7));
  if (period === "MONTH") first = `${today.slice(0, 7)}-01`;
  if (period === "CUSTOM") {
    const valid = (value: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(String(value)) && !Number.isNaN(Date.parse(String(value)));
    if (!valid(query.from) || !valid(query.to) || String(query.from) > String(query.to)) fail(422, "INVALID_DATE", "Send from and to as YYYY-MM-DD.");
    first = String(query.from);
    last = String(query.to);
  }
  const days = Math.round((Date.parse(last) - Date.parse(first)) / DAY) + 1;
  if (days > 370) fail(422, "RANGE_TOO_LONG", "Choose a range of 370 days or less.");
  const from = startOfDay(first, zone);
  const to = new Date(startOfDay(shift(last, 1), zone).getTime() - 1);
  return { period, zone, first, days, shift, from, to, previousFrom: startOfDay(shift(first, -days), zone), previousTo: new Date(from.getTime() - 1) };
}

export const getGrowth = handled(async (req, res) => {
  const range = periodRange(req.query);
  const members = { status: { not: "REMOVED" }, role: { not: "SUPER_ADMIN" as const } };
  const [total, previousTotal, joined, previousJoined, active, previousActive, seafarers, family, individuals, linked] = await Promise.all([
    prisma.user.count({ where: { ...members, createdAt: { lte: range.to } } }),
    prisma.user.count({ where: { ...members, createdAt: { lte: range.previousTo } } }),
    prisma.user.findMany({ where: { ...members, createdAt: { gte: range.from, lte: range.to } }, select: { createdAt: true } }),
    prisma.user.count({ where: { ...members, createdAt: { gte: range.previousFrom, lte: range.previousTo } } }),
    activityBetween(range.from, range.to),
    activityBetween(range.previousFrom, range.previousTo),
    prisma.user.count({ where: { AND: [members, userTypeWhere("SEAFARER")] } }),
    prisma.user.count({ where: { AND: [members, userTypeWhere("FAMILY")] } }),
    prisma.user.count({ where: { AND: [members, userTypeWhere("INDIVIDUAL")] } }),
    prisma.user.count({ where: { ...members, companyId: { not: null } } }),
  ]);
  const everyone = await prisma.user.count({ where: members });
  const series = [];
  const step = Math.max(1, Math.ceil(range.days / 31));
  let running = total - joined.length;
  for (let offset = 0; offset < range.days; offset += step) {
    const day = range.shift(range.first, offset);
    const start = startOfDay(day, range.zone).getTime();
    const end = Math.min(startOfDay(range.shift(day, step), range.zone).getTime(), range.to.getTime() + 1);
    const added = joined.filter((item) => item.createdAt.getTime() >= start && item.createdAt.getTime() < end).length;
    running += added;
    series.push({ date: day, totalUsers: running, newRegistrations: added, activeUsers: distinctUsers(active.filter((item) => item.at >= start && item.at < end)) });
  }
  res.json({
    period: range.period, from: range.from, to: range.to,
    totalUsers: { value: total, previous: previousTotal },
    newRegistrations: { value: joined.length, previous: previousJoined },
    activeUsers: { value: distinctUsers(active), previous: distinctUsers(previousActive) },
    series,
    usersByType: { seafarers, familyMembers: family, individuals, providers: everyone - seafarers - family - individuals, total: everyone },
    companyAssociation: { companyLinked: linked, independent: everyone - linked },
  });
});

export const getEngagement = handled(async (req, res) => {
  const range = periodRange(req.query);
  const rows = await activityBetween(range.from, range.to);
  const total = distinctUsers(rows);
  res.json({
    period: range.period,
    activeUsers: total,
    features: FEATURES.map(([key, label]) => {
      const users = distinctUsers(rows.filter((row) => row.key === key));
      return { key, label, users, percent: total ? Math.round((users / total) * 100) : 0 };
    }).sort((a, b) => b.percent - a.percent),
  });
});

export const getMarketplaceAnalytics = handled(async (req, res) => {
  const now = new Date();
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5, 1));
  const recent = new Date(now.getTime() - 30 * DAY);
  const created = { createdAt: { gte: start } };
  const select = { createdAt: true };
  const [enquiries, reservations, enrolments, ports, range] = await Promise.all([
    prisma.marketplaceEnquiry.findMany({ where: created, select }),
    prisma.resortReservation.findMany({ where: created, select }),
    prisma.programmeEnrolment.findMany({ where: created, select }),
    prisma.marketplaceEnquiry.groupBy({ by: ["port"], where: { createdAt: { gte: recent }, port: { not: null } }, _count: { _all: true } }),
    Promise.resolve(req.query.period ? periodRange(req.query) : { from: start, to: now }),
  ]);
  const all = [...enquiries, ...reservations, ...enrolments];
  const bookingsPerMonth = Array.from({ length: 6 }, (_, index) => {
    const month = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + index, 1)).toISOString().slice(0, 7);
    return { month, bookings: all.filter((item) => item.createdAt.toISOString().slice(0, 7) === month).length };
  });
  const revenue = await revenueSources(range.from, range.to);
  const sources = [
    { key: "PROVIDER_FEES", label: "Provider fees", amount: revenue.providerFees },
    { key: "FLEET_PLANS", label: "Fleet plans", amount: revenue.fleetPlans },
    { key: "PROVIDER_SUBSCRIPTIONS", label: "Provider subscriptions", amount: revenue.providerSubscriptions },
    { key: "OTHER", label: "Other", amount: Math.round((revenue.tokenSales + revenue.other) * 100) / 100 },
  ];
  res.json({
    bookingsPerMonth,
    bookingsByPort: ports.map((item) => ({ port: item.port, bookings: item._count._all })).sort((a, b) => b.bookings - a.bookings).slice(0, 10),
    revenue: { currency: "INR", total: Math.round((sources.reduce((sum, item) => sum + item.amount, 0) - revenue.creditNotes) * 100) / 100, creditNotes: revenue.creditNotes, sources },
  });
});

export const getProviderAnalytics = handled(async (_req, res) => {
  const [invites, enquiries] = await Promise.all([
    prisma.marketplaceInvitation.findMany({ where: { adminManaged: true, kind: { in: ["PRACTITIONER", "RESORT"] } }, select: { openedAt: true, status: true, recipientUserId: true } }),
    prisma.marketplaceEnquiry.findMany({ select: { status: true, appointment: { select: { status: true } } } }),
  ]);
  const accepted = invites.filter((item) => item.status === "ACCEPTED" && item.recipientUserId);
  const joined = accepted.map((item) => item.recipientUserId!);
  const [practitioners, resorts] = await Promise.all([
    prisma.practitionerProfile.findMany({ where: { userId: { in: joined }, approvalStatus: "APPROVED" }, select: { userId: true } }),
    prisma.resortOwnerProfile.findMany({ where: { userId: { in: joined }, properties: { some: { status: "PUBLISHED" } } }, select: { userId: true } }),
  ]);
  const live = new Set([...practitioners, ...resorts].map((item) => item.userId)).size;
  const sent = invites.length;
  const outcomes = enquiries.map(consultationStatus);
  const count = (status: string) => outcomes.filter((item) => item === status).length;
  res.json({
    invitations: {
      sent,
      opened: invites.filter((item) => item.openedAt || item.status === "ACCEPTED").length,
      startedSigningUp: accepted.length,
      live,
      conversionRate: sent ? Math.round((live / sent) * 1000) / 10 : 0,
    },
    consultations: {
      total: outcomes.length,
      completed: count("COMPLETED"),
      upcoming: count("CONFIRMED"),
      awaitingConfirmation: count("AWAITING_CONFIRMATION"),
      cancelled: count("CANCELLED"),
    },
  });
});

export async function overviewExtras() {
  const now = new Date();
  const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const [members, resorts, companies, totals] = await Promise.all([
    prisma.user.count({ where: { role: { in: ["USER", "COMPANY_ADMIN"] }, status: { not: "REMOVED" } } }),
    prisma.resortProperty.count(),
    prisma.company.count(),
    tokenTotals(month),
  ]);
  const { allocatedSince, ...tokens } = totals;
  return {
    members, resorts, companies,
    tokens: { ...tokens, allocatedThisMonth: allocatedSince },
  };
}
