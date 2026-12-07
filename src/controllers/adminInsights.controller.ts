import { Prisma } from "@prisma/client";
import { isTimeZone } from "../services/availability";
import { PlatformError, prisma, serializable } from "../services/platform.service";
import { audit } from "../services/records";
import { creditTokensInTransaction } from "../services/token.service";
import { handled } from "../utils/handled";

export const ADMIN_GRANT = "ADMIN_GRANT";
const MAX_GRANT = 100000;
const DAY = 86400000;

export const grantTokens = handled(async (req, res) => {
  const userId = String(req.params.id);
  const reason = String(req.body?.reason || "").trim();
  const requestId = String(req.body?.requestId || "").trim();
  const raw = String(req.body?.amount ?? "").trim();
  if (!/^\d+(\.\d{1,2})?$/.test(raw) || Number(raw) <= 0 || Number(raw) > MAX_GRANT) {
    throw new PlatformError(400, "INVALID_TOKEN_AMOUNT", `Enter between 0.01 and ${MAX_GRANT} tokens, with at most 2 decimals.`);
  }
  if (reason.length < 3 || reason.length > 500) throw new PlatformError(400, "REASON_REQUIRED", "Add a short reason for the audit log.");
  if (requestId.length < 8 || requestId.length > 100) throw new PlatformError(400, "REQUEST_ID_REQUIRED", "Please reload the page and try again.");
  const amount = new Prisma.Decimal(raw);

  const result = await serializable(async (tx) => {
    const user = await tx.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!user) throw new PlatformError(404, "NOT_FOUND", "User not found.");
    const done = await tx.tokenTransaction.findFirst({ where: { userId, featureKey: ADMIN_GRANT, referenceId: requestId } });
    if (done) {
      if (!done.amount.equals(amount)) throw new PlatformError(409, "REQUEST_REUSED", "Please reload the page and try again.");
      const wallet = await tx.tokenWallet.findUniqueOrThrow({ where: { userId } });
      return { balance: wallet.balance, duplicate: true };
    }
    const wallet = await creditTokensInTransaction(tx, { userId, amount, featureKey: ADMIN_GRANT, referenceId: requestId, reason, source: "ADMIN" });
    await audit(tx, {
      actorId: req.user.userId, action: "TOKENS_GRANTED", targetType: "USER", targetId: userId, reason,
      before: { balance: wallet.balance.minus(amount) }, after: { balance: wallet.balance, added: amount },
    });
    return { balance: wallet.balance, duplicate: false };
  });
  res.status(result.duplicate ? 200 : 201).json(result);
});

const RANGES = { "30d": { size: 1, count: 30 }, "90d": { size: 7, count: 13 }, "12m": { size: 0, count: 12 } } as const;

const iso = (date: Date) => date.toISOString().slice(0, 10);
const addDays = (day: string, days: number) => iso(new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY));
const addMonths = (day: string, months: number) => {
  const [year, month, date] = day.split("-").map(Number);
  const last = new Date(Date.UTC(year, month + months, 0)).getUTCDate();
  return iso(new Date(Date.UTC(year, month - 1 + months, Math.min(date, last))));
};

function periods(range: keyof typeof RANGES, today: string) {
  const { size, count } = RANGES[range];
  if (!size) {
    const month = `${today.slice(0, 7)}-01`;
    const buckets = Array.from({ length: count }, (_, index) => {
      const start = addMonths(month, index - count + 1);
      const end = addDays(addMonths(start, 1), -1);
      return { start, end: end > today ? today : end };
    });
    return { buckets, previous: { start: addMonths(buckets[0].start, -12), end: addMonths(today, -12) } };
  }
  const first = addDays(today, 1 - size * count);
  const buckets = Array.from({ length: count }, (_, index) => ({ start: addDays(first, index * size), end: addDays(first, (index + 1) * size - 1) }));
  return { buckets, previous: { start: addDays(first, -size * count), end: addDays(first, -1) } };
}

type Row = { day: string; value: number };
type BookingRow = Row & { status: string; closedReason: string | null };

const localDay = (column: string, zone: string) => Prisma.sql`to_char((${Prisma.raw(column)} AT TIME ZONE 'UTC') AT TIME ZONE ${zone}, 'YYYY-MM-DD')`;

function outcome(row: BookingRow) {
  if (row.closedReason === "EXPIRED") return "EXPIRED";
  if (["PENDING", "TIME_PROPOSED", "RESCHEDULE_REQUESTED"].includes(row.status)) return "WAITING";
  if (row.status === "CONFIRMED") return "CONFIRMED";
  if (row.status === "DECLINED") return "DECLINED";
  return "CLOSED";
}

export const getAnalytics = handled(async (req, res) => {
  const range = (Object.keys(RANGES) as (keyof typeof RANGES)[]).find((key) => key === req.query.range) || "30d";
  const zone = isTimeZone(req.query.timeZone) ? String(req.query.timeZone) : "UTC";
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const { buckets, previous } = periods(range, today);
  const since = new Date(Date.parse(`${previous.start}T00:00:00Z`) - 2 * DAY);

  const [signups, bookings, held, fees, granted, roles] = await Promise.all([
    prisma.$queryRaw<Row[]>`SELECT ${localDay('"createdAt"', zone)} AS day, COUNT(*)::float8 AS value FROM "User" WHERE "createdAt" >= ${since} GROUP BY 1`,
    prisma.$queryRaw<BookingRow[]>`SELECT ${localDay('"createdAt"', zone)} AS day, "status"::text AS status, "closedReason"::text AS "closedReason", COUNT(*)::float8 AS value FROM "MarketplaceEnquiry" WHERE "createdAt" >= ${since} GROUP BY 1, 2, 3`,
    prisma.$queryRaw<Row[]>`SELECT ${localDay('"createdAt"', zone)} AS day, SUM("amount")::float8 AS value FROM "MarketplacePayment" WHERE "createdAt" >= ${since} GROUP BY 1`,
    prisma.$queryRaw<Row[]>`SELECT ${localDay('"releasedAt"', zone)} AS day, SUM("platformAmount")::float8 AS value FROM "MarketplacePayment" WHERE "status"::text = 'RELEASED' AND "releasedAt" >= ${since} GROUP BY 1`,
    prisma.$queryRaw<Row[]>`SELECT ${localDay('"createdAt"', zone)} AS day, SUM("amount")::float8 AS value FROM "TokenTransaction" WHERE "featureKey" = ${ADMIN_GRANT} AND "createdAt" >= ${since} GROUP BY 1`,
    prisma.user.groupBy({ by: ["role"], _count: { _all: true } }),
  ]);

  const series: Record<string, Row[]> = { signups, bookings, held, fees, granted };
  const within = (rows: Row[], start: string, end: string) =>
    Math.round(rows.reduce((sum, row) => (row.day >= start && row.day <= end ? sum + row.value : sum), 0) * 1e6) / 1e6;
  const totals = (start: string, end: string) => Object.fromEntries(Object.entries(series).map(([key, rows]) => [key, within(rows, start, end)]));
  const outcomes: Record<string, number> = { CONFIRMED: 0, WAITING: 0, DECLINED: 0, EXPIRED: 0, CLOSED: 0 };
  for (const row of bookings) if (row.day >= buckets[0].start && row.day <= today) outcomes[outcome(row)] += row.value;

  res.json({
    range,
    timeZone: zone,
    buckets: buckets.map((bucket) => ({ ...bucket, ...totals(bucket.start, bucket.end) })),
    totals: totals(buckets[0].start, today),
    previous: totals(previous.start, previous.end),
    outcomes: Object.entries(outcomes).map(([key, count]) => ({ key, count })),
    roles: roles.map((item) => ({ key: item.role, count: item._count._all })).sort((a, b) => b.count - a.count),
  });
});
