import { MarketplaceEnquiryStatus, PayoutStatus, PractitionerApprovalStatus, Prisma } from "@prisma/client";
import { sweepQuietly } from "../services/booking.service";
import { overviewExtras } from "./superadmin/overview";
import { adminResolvePayment, earningsSummary, presentPayout, transitionPayout } from "../services/earnings.service";
import { PlatformError, prisma } from "../services/platform.service";
import { handled } from "../utils/handled";
import { openFields } from "../utils/messageCrypto";

const LIMIT = 20;

function paging(query: any) {
  const page = Math.max(1, Math.floor(Number(query.page) || 1));
  return { page, skip: (page - 1) * LIMIT, take: LIMIT };
}

const search = (query: any) => {
  const q = String(query.q || "").trim().slice(0, 100);
  return q ? { contains: q, mode: "insensitive" as const } : null;
};

const person = (contains: ReturnType<typeof search>): Prisma.UserWhereInput => ({ OR: [{ fullName: contains }, { email: contains }] });

const pick = <T extends string>(values: Record<string, T>, value: unknown) => Object.values(values).find((item) => item === value);

const found = <T>(record: T | null) => {
  if (!record) throw new PlatformError(404, "NOT_FOUND", "Record not found.");
  return record;
};

const page = (rows: unknown[], total: number, current: number) => ({ rows, pagination: { page: current, total, totalPages: Math.ceil(total / LIMIT) } });

const identity = { select: { id: true, fullName: true, email: true } };
const account = { select: { id: true, fullName: true, email: true, status: true, contactNumber: true, homeCountry: true } };
const practitionerName = { select: { id: true, slug: true, user: identity } };
const history = (targetType: string, targetId: string) =>
  prisma.adminAuditLog.findMany({ where: { targetType, targetId }, orderBy: { createdAt: "desc" }, take: 50 });
const ledgerFor = (where: Prisma.MarketplaceLedgerEntryWhereInput) =>
  prisma.marketplaceLedgerEntry.findMany({ where, orderBy: { createdAt: "asc" }, take: 100 });

export const getOverview = handled(async (_req, res) => {
  await sweepQuietly();
  const [users, practitioners, openRequests, held, released, refunded, disputed, payouts] = await Promise.all([
    prisma.user.count({ where: { status: { not: "REMOVED" } } }),
    prisma.practitionerProfile.count({ where: { user: { status: { not: "REMOVED" } } } }),
    prisma.marketplaceEnquiry.count({ where: { status: { in: ["PENDING", "TIME_PROPOSED", "RESCHEDULE_REQUESTED"] } } }),
    prisma.marketplacePayment.aggregate({ where: { status: "HELD" }, _sum: { amount: true }, _count: true }),
    prisma.marketplacePayment.aggregate({ where: { status: "RELEASED" }, _sum: { platformAmount: true, providerAmount: true }, _count: true }),
    prisma.marketplacePayment.aggregate({ where: { refundedAmount: { gt: 0 } }, _sum: { refundedAmount: true }, _count: true }),
    prisma.marketplacePayment.count({ where: { disputedAt: { not: null } } }),
    prisma.payoutRequest.aggregate({ where: { status: { in: ["REQUESTED", "APPROVED"] } }, _sum: { amount: true }, _count: true }),
  ]);
  res.json({
    ...(await overviewExtras()),
    users, practitioners, openRequests, disputed,
    held: { count: held._count, tokens: held._sum.amount || 0 },
    released: { count: released._count, platformTokens: released._sum.platformAmount || 0, providerTokens: released._sum.providerAmount || 0 },
    refunded: { count: refunded._count, tokens: refunded._sum.refundedAmount || 0 },
    payouts: { count: payouts._count, tokens: payouts._sum.amount || 0 },
  });
});

export const listPractitioners = handled(async (req, res) => {
  const { page: current, skip, take } = paging(req.query);
  const q = search(req.query);
  const approvalStatus = pick(PractitionerApprovalStatus, req.query.filter);
  const accountStatus = req.query.status === "SUSPENDED" || req.query.status === "ACTIVE" ? String(req.query.status) : { not: "REMOVED" };
  const where: Prisma.PractitionerProfileWhereInput = { user: { AND: [{ status: accountStatus }, q ? person(q) : {}] }, ...(approvalStatus ? { approvalStatus } : {}) };
  const [rows, total] = await Promise.all([
    prisma.practitionerProfile.findMany({ where, skip, take, orderBy: { updatedAt: "desc" }, select: {
      id: true, slug: true, approvalStatus: true, isVisible: true, sessionPrice: true, currency: true, createdAt: true, professionalTitle: true, practitionerType: true,
      user: account, specialties: { select: { specialty: { select: { name: true } } } }, services: { where: { active: true }, select: { name: true } },
    } }),
    prisma.practitionerProfile.count({ where }),
  ]);
  res.json(page(rows.map((row) => ({ ...row, specialties: row.specialties.map((item) => item.specialty.name), services: row.services.map((item) => item.name) })), total, current));
});

export const getPractitioner = handled(async (req, res) => {
  const id = String(req.params.id);
  const profile = found(await prisma.practitionerProfile.findUnique({
    where: { id },
    select: {
      id: true, slug: true, approvalStatus: true, isVisible: true, acceptingNewClients: true, sessionPrice: true, currency: true,
      sessionDurationMinutes: true, professionalTitle: true, practitionerType: true, shortBio: true, about: true, location: true, experienceYears: true,
      languages: true, createdAt: true, user: account,
      specialties: { select: { specialty: { select: { name: true } } } },
      qualifications: { select: { id: true, qualificationName: true, institution: true, year: true } },
      services: { where: { active: true }, select: { id: true, name: true, durationMinutes: true, priceInr: true } },
      schedule: { select: { timeZone: true, minNoticeMinutes: true, horizonDays: true, updatedAt: true } },
    },
  }));
  const [earnings, audit, programmes] = await Promise.all([
    earningsSummary(prisma, profile.user.id), history("PRACTITIONER", id),
    prisma.programme.findMany({ where: { practitionerId: id }, orderBy: { createdAt: "desc" }, take: 50, select: { id: true, name: true, type: true, status: true, startDate: true, price: true, currency: true } }),
  ]);
  res.json({ record: { ...profile, specialties: profile.specialties.map((item) => item.specialty.name), programmes, earnings }, audit });
});

export const listBookings = handled(async (req, res) => {
  await sweepQuietly();
  const { page: current, skip, take } = paging(req.query);
  const q = search(req.query);
  const status = pick(MarketplaceEnquiryStatus, req.query.filter);
  const where: Prisma.MarketplaceEnquiryWhereInput = {
    ...(q ? { OR: [{ user: person(q) }, { practitioner: { user: person(q) } }, { supportTopic: q }] } : {}),
    ...(status ? { status } : {}),
    ...(req.query.filter === "EXPIRED" ? { closedReason: "EXPIRED" } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.marketplaceEnquiry.findMany({
      where, skip, take, orderBy: { createdAt: "desc" },
      select: { id: true, status: true, closedReason: true, supportTopic: true, bookingFlow: true, createdAt: true, requestedStart: true, user: identity, practitioner: practitionerName, appointment: { select: { status: true, scheduledStart: true } }, payment: { select: { status: true, amount: true } } },
    }),
    prisma.marketplaceEnquiry.count({ where }),
  ]);
  res.json(page(rows, total, current));
});

export const getBooking = handled(async (req, res) => {
  const record = found(await prisma.marketplaceEnquiry.findUnique({
    where: { id: String(req.params.id) },
    select: {
      id: true, status: true, closedReason: true, supportTopic: true, bookingFlow: true, serviceName: true, freeIntro: true, createdAt: true,
      requestedStart: true, requestedEnd: true, timeZone: true, expiresAt: true, user: identity, practitioner: practitionerName,
      appointment: { select: { id: true, status: true, scheduledStart: true, scheduledEnd: true, sessionFee: true, currency: true, userJoinedAt: true, practitionerJoinedAt: true, completedAt: true, cancelledAt: true } },
      proposals: { orderBy: { createdAt: "asc" }, select: { id: true, status: true, proposedBy: true, proposedStart: true, durationMinutes: true, sessionFee: true, expiresAt: true } },
      payment: { select: { id: true, status: true, amount: true, refundedAmount: true, feePercent: true, platformAmount: true, providerAmount: true, disputedAt: true } },
      events: { orderBy: { createdAt: "asc" }, select: { id: true, type: true, actorId: true, createdAt: true } },
    },
  }));
  res.json({ record });
});

export const listPayments = handled(async (req, res) => {
  await sweepQuietly();
  const { page: current, skip, take } = paging(req.query);
  const q = search(req.query);
  const views: Record<string, Prisma.MarketplacePaymentWhereInput> = {
    HELD: { status: "HELD" },
    RELEASED: { status: "RELEASED" },
    REFUNDS: { refundedAmount: { gt: 0 } },
    DISPUTED: { disputedAt: { not: null } },
  };
  const where: Prisma.MarketplacePaymentWhereInput = {
    AND: [views[String(req.query.filter || "")] || {}, q ? { OR: [{ payer: person(q) }, { providerUser: person(q) }] } : {}],
  };
  const [rows, total] = await Promise.all([
    prisma.marketplacePayment.findMany({ where, skip, take, orderBy: { createdAt: "desc" }, include: { payer: identity, providerUser: identity } }),
    prisma.marketplacePayment.count({ where }),
  ]);
  res.json(page(openFields(rows), total, current));
});

export const getPayment = handled(async (req, res) => {
  const id = String(req.params.id);
  const record = found(await prisma.marketplacePayment.findUnique({ where: { id }, include: { payer: identity, providerUser: identity } }));
  const [ledger, audit] = await Promise.all([ledgerFor({ paymentId: id }), history("PAYMENT", id)]);
  res.json({ record: openFields(record), ledger, audit });
});

export const resolvePayment = handled(async (req, res) => {
  res.json({ record: openFields(await adminResolvePayment(req.user.userId, String(req.params.id), String(req.params.action), req.body)) });
});

export const listEarnings = handled(async (req, res) => {
  const { page: current, skip, take } = paging(req.query);
  const q = search(req.query);
  const where: Prisma.UserWhereInput = { AND: [{ paymentsEarned: { some: {} } }, q ? person(q) : {}] };
  const [users, total] = await Promise.all([
    prisma.user.findMany({ where, skip, take, orderBy: { fullName: "asc" }, select: { id: true, fullName: true, email: true, practitionerProfile: { select: { id: true } } } }),
    prisma.user.count({ where }),
  ]);
  const rows = [];
  for (const user of users) rows.push({ ...user, earnings: await earningsSummary(prisma, user.id) });
  res.json(page(rows, total, current));
});

export const listPayouts = handled(async (req, res) => {
  const { page: current, skip, take } = paging(req.query);
  const q = search(req.query);
  const status = pick(PayoutStatus, req.query.filter);
  const where: Prisma.PayoutRequestWhereInput = { ...(q ? { user: person(q) } : {}), ...(status ? { status } : {}) };
  const [rows, total] = await Promise.all([
    prisma.payoutRequest.findMany({ where, skip, take, orderBy: { createdAt: "desc" }, include: { user: identity } }),
    prisma.payoutRequest.count({ where }),
  ]);
  res.json(page(rows.map((item) => presentPayout(item, false)), total, current));
});

export const getPayout = handled(async (req, res) => {
  const id = String(req.params.id);
  const record = found(await prisma.payoutRequest.findUnique({ where: { id }, include: { user: identity } }));
  const [ledger, audit, earnings] = await Promise.all([ledgerFor({ payoutId: id }), history("PAYOUT", id), earningsSummary(prisma, record.userId)]);
  res.setHeader("Cache-Control", "no-store");
  res.json({ record: presentPayout(record, true), ledger, audit, earnings });
});

export const actOnPayout = handled(async (req, res) => {
  const payout = await transitionPayout(req.user.userId, String(req.params.id), String(req.params.action), req.body);
  res.json({ record: presentPayout(payout, false) });
});

export const listAudit = handled(async (req, res) => {
  const { page: current, skip, take } = paging(req.query);
  const q = search(req.query);
  const where: Prisma.AdminAuditLogWhereInput = q ? { OR: [{ action: q }, { reason: q }, { targetId: q }] } : {};
  const [rows, total] = await Promise.all([
    prisma.adminAuditLog.findMany({ where, skip, take, orderBy: { createdAt: "desc" } }),
    prisma.adminAuditLog.count({ where }),
  ]);
  const actors = await prisma.user.findMany({ where: { id: { in: rows.map((item) => item.actorId) } }, ...identity });
  const names = new Map(actors.map((item) => [item.id, item.fullName]));
  res.json(page(rows.map((item) => ({ ...item, actorName: names.get(item.actorId) || item.actorId })), total, current));
});
