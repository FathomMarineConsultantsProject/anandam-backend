import { Prisma } from "@prisma/client";
import { companyStatus, expiryCutoff, linkUsers, newCompanyCode, PLANS } from "../../services/company.service";
import { prisma, serializable, type Tx } from "../../services/platform.service";
import { audit } from "../../services/records";
import { handled } from "../../utils/handled";
import {
  amountOf, DAY, dateOf, EXPORT_LIMIT, fail, found, money, need, needEmail, oneOf, optionalOf, pageOf, paging, searchTerm, sendCsv, text, whole,
} from "./shared";
import { userType } from "./people";

const PAYMENT = ["PAID", "PENDING", "OVERDUE"] as const;
const CYCLES = ["ANNUAL", "QUARTERLY", "MONTHLY"] as const;
const PROPOSAL_STATUS = ["NEW", "IN_DISCUSSION", "CLOSED"] as const;
const RENEWAL_WINDOW_DAYS = 60;

async function linkedCounts(companyIds: string[]) {
  const groups = await prisma.user.groupBy({ by: ["companyId"], where: { companyId: { in: companyIds } }, _count: { _all: true } });
  return new Map(groups.map((item) => [item.companyId, item._count._all]));
}

function companyWhere(query: any): Prisma.CompanyWhereInput {
  const q = searchTerm(query);
  const plan = optionalOf(query.plan, PLANS);
  const status = optionalOf(query.status, ["ACTIVE", "EXPIRED", "SUSPENDED"] as const);
  const and: Prisma.CompanyWhereInput[] = [];
  if (q) and.push({ OR: [{ name: q }, { email: q }] });
  if (plan) and.push({ plan });
  if (status === "SUSPENDED") and.push({ suspendedAt: { not: null } });
  if (status === "ACTIVE") and.push({ suspendedAt: null, expiryDate: { gte: expiryCutoff() } });
  if (status === "EXPIRED") and.push({ suspendedAt: null, expiryDate: { lt: expiryCutoff() } });
  return { AND: and };
}

async function presentCompanies(companies: Prisma.CompanyGetPayload<{}>[]) {
  const counts = await linkedCounts(companies.map((item) => item.id));
  return companies.map((item) => ({ ...item, status: companyStatus(item), linkedUsers: counts.get(item.id) || 0, purchasedOn: item.startDate }));
}

export const listCompanies = handled(async (req, res) => {
  const { page, limit, skip, take } = paging(req.query);
  const where = companyWhere(req.query);
  const now = new Date();
  const [rows, total, all, active, renewals] = await Promise.all([
    prisma.company.findMany({ where, skip, take, orderBy: { createdAt: "desc" } }),
    prisma.company.count({ where }),
    prisma.company.count(),
    prisma.company.count({ where: { suspendedAt: null, expiryDate: { gte: expiryCutoff() } } }),
    prisma.company.count({ where: { suspendedAt: null, renewalDate: { gte: now, lte: new Date(now.getTime() + RENEWAL_WINDOW_DAYS * DAY) } } }),
  ]);
  res.json({ ...pageOf(await presentCompanies(rows), total, page, limit), stats: { total: all, activeSubscriptions: active, upcomingRenewals: renewals } });
});

export const exportCompanies = handled(async (req, res) => {
  const rows = await prisma.company.findMany({ where: companyWhere(req.query), take: EXPORT_LIMIT, orderBy: { createdAt: "desc" } });
  sendCsv(res, "companies", [
    ["Company", (row) => row.name], ["Email", (row) => row.email], ["Plan", (row) => row.plan], ["Vessels", (row) => row.vessels],
    ["Berths", (row) => row.berths], ["Linked users", (row) => row.linkedUsers], ["Subscription", (row) => row.subscriptionAmount],
    ["Currency", (row) => row.currency], ["Purchased on", (row) => row.startDate], ["Renewal", (row) => row.renewalDate], ["Status", (row) => row.status],
  ], await presentCompanies(rows));
});

export const getCompany = handled(async (req, res) => {
  const id = String(req.params.id);
  const company = found(await prisma.company.findUnique({ where: { id } }), "Company");
  const [members, terms, invoices, allocated, audits, active] = await Promise.all([
    prisma.user.findMany({ where: { companyId: id }, select: { id: true, role: true, rank: true, vessel: true, familyMembership: { select: { role: true } } } }),
    prisma.companyTerm.findMany({ where: { companyId: id }, orderBy: { startDate: "desc" } }),
    prisma.invoice.findMany({ where: { companyId: id }, orderBy: { invoiceDate: "desc" }, take: 50, select: { id: true, number: true, invoiceDate: true, amount: true, currency: true, tokens: true, status: true } }),
    prisma.tokenTransaction.aggregate({ where: { featureKey: "ADMIN_GRANT", createdAt: { gte: company.startDate }, user: { companyId: id } }, _sum: { amount: true } }),
    prisma.adminAuditLog.findMany({ where: { targetType: "COMPANY", targetId: id }, orderBy: { createdAt: "desc" }, take: 50 }),
    prisma.userPresence.findMany({ where: { lastSeenAt: { gte: new Date(Date.now() - 30 * DAY) } }, select: { userId: true } }),
  ]);
  const online = new Set(active.map((item) => item.userId));
  const types = members.map(userType);
  res.json({
    record: {
      ...company,
      status: companyStatus(company),
      linkedUsers: {
        total: members.length,
        active: members.filter((item) => online.has(item.id)).length,
        seafarers: types.filter((item) => item === "SEAFARER").length,
        familyMembers: types.filter((item) => item === "FAMILY").length,
        individuals: types.filter((item) => item === "INDIVIDUAL").length,
        coverageLeft: Math.max(0, company.berths - members.length),
      },
      tokens: { included: company.includedTokens, allocated: allocated._sum.amount || 0, balance: company.tokenBalance },
      paymentHistory: terms,
      invoices,
    },
    audit: audits,
  });
});

function companyFields(body: any, current?: Prisma.CompanyGetPayload<{}>) {
  const pick = <T>(key: string, read: (value: unknown) => T, fallback: T) => (body?.[key] === undefined ? fallback : read(body[key]));
  const optionalText = (key: keyof Prisma.CompanyGetPayload<{}>, max = 300) =>
    pick(String(key), (value) => text(value, max) || null, (current?.[key] as string | null) ?? null);
  const list = (value: unknown) => (Array.isArray(value) ? value.map((item) => text(item, 80)).filter(Boolean).slice(0, 30) : []);
  const startDate = dateOf(body?.startDate, "Start date", current?.startDate ?? new Date());
  const oneYear = new Date(startDate);
  oneYear.setUTCFullYear(oneYear.getUTCFullYear() + 1);
  const expiryDate = dateOf(body?.expiryDate, "Expiry date", current && body?.startDate === undefined ? current.expiryDate : new Date(oneYear.getTime() - DAY));
  if (expiryDate <= startDate) fail(422, "INVALID_DATE", "Expiry date must be after the start date.");
  return {
    name: pick("name", (value) => need(value, "Company name"), current?.name ?? ""),
    email: pick("email", (value) => needEmail(value, "Company email"), current?.email ?? ""),
    industry: optionalText("industry"),
    location: optionalText("location"),
    registeredAddress: optionalText("registeredAddress", 600),
    website: optionalText("website"),
    phone: optionalText("phone", 40),
    adminName: optionalText("adminName", 120),
    adminDesignation: optionalText("adminDesignation", 120),
    adminEmail: optionalText("adminEmail", 254),
    adminPhone: optionalText("adminPhone", 40),
    plan: pick("plan", (value) => oneOf(value, PLANS, "Plan"), current?.plan ?? ""),
    perBerthMonthly: pick<Prisma.Decimal | number | null>("perBerthMonthly", (value) => amountOf(value, "Per berth price", { optional: true }), current?.perBerthMonthly ?? null),
    subscriptionAmount: pick<Prisma.Decimal | number>("subscriptionAmount", (value) => money(value, "Subscription amount"), current?.subscriptionAmount ?? -1),
    currency: pick("currency", (value) => need(value, "Currency", 3).toUpperCase(), current?.currency ?? "INR"),
    billingCycle: pick<string>("billingCycle", (value) => oneOf(value, CYCLES, "Billing cycle"), current?.billingCycle ?? "ANNUAL"),
    vessels: pick("vessels", (value) => whole(value, "Vessels", 0), current?.vessels ?? -1),
    berths: pick("berths", (value) => whole(value, "Berths", 0), current?.berths ?? -1),
    includedTokens: pick<Prisma.Decimal | number>("includedTokens", (value) => money(value, "Included tokens"), current?.includedTokens ?? 0),
    startDate,
    expiryDate,
    renewalDate: dateOf(body?.renewalDate, "Renewal date", current && body?.expiryDate === undefined && body?.startDate === undefined ? current.renewalDate ?? new Date(expiryDate.getTime() + DAY) : new Date(expiryDate.getTime() + DAY)),
    paymentStatus: pick<string>("paymentStatus", (value) => oneOf(value, PAYMENT, "Payment status"), current?.paymentStatus ?? "PENDING"),
    fleetTypes: pick("fleetTypes", list, current?.fleetTypes ?? []),
    crewNationalities: pick("crewNationalities", list, current?.crewNationalities ?? []),
  };
}

async function recordTerm(tx: Tx, actorId: string, company: Prisma.CompanyGetPayload<{}>, label: string) {
  await tx.companyTerm.create({
    data: { companyId: company.id, label, plan: company.plan, amount: company.subscriptionAmount, currency: company.currency, startDate: company.startDate, status: company.paymentStatus },
  });
  if (company.paymentStatus === "PAID") await recordPlanPayment(tx, actorId, company);
}

async function recordPlanPayment(tx: Tx, actorId: string, company: Prisma.CompanyGetPayload<{}>) {
  const reference = `term ${company.startDate.toISOString().slice(0, 10)}`;
  if (await tx.paymentReceipt.findFirst({ where: { companyId: company.id, category: "FLEET_PLAN", reference }, select: { id: true } })) return;
  await tx.paymentReceipt.create({
    data: {
      category: "FLEET_PLAN", reference, payerName: company.name, amount: company.subscriptionAmount, currency: company.currency,
      companyId: company.id, receivedOn: new Date(), createdById: actorId,
    },
  });
}

export const createCompany = handled(async (req, res) => {
  const data = companyFields(req.body);
  if (!data.name) fail(422, "MISSING_FIELD", "Company name is required.");
  if (!data.email) fail(422, "MISSING_FIELD", "Company email is required.");
  if (!data.plan) fail(422, "MISSING_FIELD", "Plan is required.");
  if (Number(data.subscriptionAmount) < 0 || data.vessels < 0 || data.berths < 0) fail(422, "MISSING_FIELD", "Subscription amount, vessels and berths are required.");
  const company = await serializable(async (tx) => {
    if (await tx.company.findUnique({ where: { email: data.email }, select: { id: true } })) fail(409, "COMPANY_EXISTS", "A company with this email already exists.");
    const created = await tx.company.create({ data: { ...data, code: await newCompanyCode(tx, data.name) } });
    await recordTerm(tx, req.user!.userId, created, `${created.plan} plan`);
    await audit(tx, { actorId: req.user!.userId, action: "COMPANY_CREATED", targetType: "COMPANY", targetId: created.id, reason: "Added by super admin", after: { name: created.name, plan: created.plan } });
    return created;
  });
  res.status(201).json({ record: { ...company, status: companyStatus(company) } });
});

export const updateCompany = handled(async (req, res) => {
  const id = String(req.params.id);
  const company = await serializable(async (tx) => {
    const current = found(await tx.company.findUnique({ where: { id } }), "Company");
    const data = companyFields(req.body, current);
    if (data.startDate.getTime() !== current.startDate.getTime() && req.body?.paymentStatus === undefined) data.paymentStatus = "PENDING";
    if (data.email !== current.email && (await tx.company.findUnique({ where: { email: data.email }, select: { id: true } }))) {
      fail(409, "COMPANY_EXISTS", "A company with this email already exists.");
    }
    const updated = await tx.company.update({ where: { id }, data });
    if (updated.startDate.getTime() !== current.startDate.getTime()) {
      await recordTerm(tx, req.user!.userId, updated, `${updated.plan} plan renewal`);
    } else if (updated.paymentStatus !== current.paymentStatus) {
      await tx.companyTerm.updateMany({ where: { companyId: id, startDate: updated.startDate }, data: { status: updated.paymentStatus } });
      if (updated.paymentStatus === "PAID") await recordPlanPayment(tx, req.user!.userId, updated);
    }
    await audit(tx, { actorId: req.user!.userId, action: "COMPANY_UPDATED", targetType: "COMPANY", targetId: id, reason: "Updated by super admin", before: current, after: updated });
    return updated;
  });
  res.json({ record: { ...company, status: companyStatus(company) } });
});

export const changeCompanyStatus = handled(async (req, res) => {
  const id = String(req.params.id);
  const status = oneOf(req.body?.status, ["ACTIVE", "SUSPENDED"] as const, "Status");
  const company = await serializable(async (tx) => {
    const current = found(await tx.company.findUnique({ where: { id } }), "Company");
    const updated = await tx.company.update({ where: { id }, data: { suspendedAt: status === "SUSPENDED" ? current.suspendedAt ?? new Date() : null } });
    await audit(tx, {
      actorId: req.user!.userId, action: status === "SUSPENDED" ? "COMPANY_SUSPENDED" : "COMPANY_REACTIVATED", targetType: "COMPANY", targetId: id,
      reason: text(req.body?.reason, 500) || "Changed by super admin",
    });
    return updated;
  });
  res.json({ record: { ...company, status: companyStatus(company) } });
});

export const deleteCompany = handled(async (req, res) => {
  const id = String(req.params.id);
  const unlinked = await serializable(async (tx) => {
    const company = found(await tx.company.findUnique({ where: { id } }), "Company");
    const users = await tx.user.updateMany({ where: { companyId: id }, data: { companyId: null, companyJoinedAt: null } });
    await tx.companyTerm.deleteMany({ where: { companyId: id } });
    await tx.company.delete({ where: { id } });
    await audit(tx, {
      actorId: req.user!.userId, action: "COMPANY_REMOVED", targetType: "COMPANY", targetId: id,
      reason: text(req.body?.reason, 500) || "Removed by super admin", before: { name: company.name, plan: company.plan },
    });
    return users.count;
  });
  res.json({ id, removed: true, unlinkedUsers: unlinked });
});

export const listCompanyUsers = handled(async (req, res) => {
  const id = String(req.params.id);
  found(await prisma.company.findUnique({ where: { id }, select: { id: true } }), "Company");
  const { page, limit, skip, take } = paging(req.query);
  const q = searchTerm(req.query);
  const where: Prisma.UserWhereInput = { companyId: id, ...(q ? { OR: [{ fullName: q }, { email: q }] } : {}) };
  const [users, total] = await Promise.all([
    prisma.user.findMany({ where, skip, take, orderBy: { companyJoinedAt: "desc" }, select: { id: true, fullName: true, email: true, role: true, status: true, rank: true, vessel: true, companyJoinedAt: true, familyMembership: { select: { role: true } }, tokenWallet: { select: { balance: true } } } }),
    prisma.user.count({ where }),
  ]);
  res.json(pageOf(users.map(({ familyMembership, rank, vessel, ...user }) => ({ ...user, userType: userType({ role: user.role, rank, vessel, familyMembership }) })), total, page, limit));
});

export const addCompanyUsers = handled(async (req, res) => {
  const id = String(req.params.id);
  const ids = Array.isArray(req.body?.userIds) ? [...new Set<string>(req.body.userIds.map((item: unknown) => text(item, 80)).filter(Boolean))] : [];
  if (!ids.length || ids.length > 100) fail(422, "INVALID_LIST", "Choose 1 to 100 users.");
  const result = await serializable(async (tx) => {
    const done = await linkUsers(tx, id, ids);
    await audit(tx, { actorId: req.user!.userId, action: "COMPANY_ASSIGNED", targetType: "COMPANY", targetId: id, reason: "Assigned by super admin", after: { userIds: ids } });
    return done;
  });
  res.json({ companyId: id, assigned: result.linked, unchanged: ids.length - result.linked });
});

export const removeCompanyUsers = handled(async (req, res) => {
  const id = String(req.params.id);
  const all = req.body?.all === true;
  const ids = Array.isArray(req.body?.userIds) ? req.body.userIds.map((item: unknown) => text(item, 80)).filter(Boolean) : [];
  if (!all && !ids.length) fail(422, "INVALID_LIST", "Choose the users to remove, or send all: true.");
  const removed = await serializable(async (tx) => {
    found(await tx.company.findUnique({ where: { id }, select: { id: true } }), "Company");
    const result = await tx.user.updateMany({ where: { companyId: id, ...(all ? {} : { id: { in: ids } }) }, data: { companyId: null, companyJoinedAt: null } });
    await audit(tx, { actorId: req.user!.userId, action: "COMPANY_ASSIGNMENTS_REMOVED", targetType: "COMPANY", targetId: id, reason: "Removed by super admin", after: { all, userIds: ids, count: result.count } });
    return result.count;
  });
  res.json({ companyId: id, removed });
});

function proposalWhere(query: any): Prisma.ProposalRequestWhereInput {
  const q = searchTerm(query);
  const status = optionalOf(query.status, PROPOSAL_STATUS);
  return { ...(status ? { status } : {}), ...(q ? { OR: [{ company: q }, { contactName: q }, { email: q }] } : {}) };
}

export const listProposals = handled(async (req, res) => {
  const { page, limit, skip, take } = paging(req.query);
  const where = proposalWhere(req.query);
  const [rows, total, groups] = await Promise.all([
    prisma.proposalRequest.findMany({ where, skip, take, orderBy: { createdAt: "desc" } }),
    prisma.proposalRequest.count({ where }),
    prisma.proposalRequest.groupBy({ by: ["status"], _count: { _all: true } }),
  ]);
  const count = (status: string) => groups.find((item) => item.status === status)?._count._all || 0;
  res.json({ ...pageOf(rows, total, page, limit), stats: { newRequests: count("NEW"), inDiscussion: count("IN_DISCUSSION"), closed: count("CLOSED") } });
});

export const exportProposals = handled(async (req, res) => {
  const rows = await prisma.proposalRequest.findMany({ where: proposalWhere(req.query), take: EXPORT_LIMIT, orderBy: { createdAt: "desc" } });
  sendCsv(res, "proposal-requests", [
    ["Company", (row) => row.company], ["Contact person", (row) => row.contactName], ["Email", (row) => row.email], ["Phone", (row) => row.phone],
    ["Plan", (row) => row.plan], ["Vessels", (row) => row.vessels], ["Berths", (row) => row.berths], ["Amount", (row) => row.amount],
    ["Currency", (row) => row.currency], ["Per berth per month", (row) => row.perBerthMonthly], ["Submitted", (row) => row.createdAt],
    ["Status", (row) => row.status], ["Notes", (row) => row.notes],
  ], rows);
});

export const getProposal = handled(async (req, res) => {
  res.json({ record: found(await prisma.proposalRequest.findUnique({ where: { id: String(req.params.id) } }), "Proposal request") });
});

export const updateProposal = handled(async (req, res) => {
  const id = String(req.params.id);
  const record = await serializable(async (tx) => {
    const current = found(await tx.proposalRequest.findUnique({ where: { id } }), "Proposal request");
    const status = oneOf(req.body?.status, PROPOSAL_STATUS, "Status", current.status as (typeof PROPOSAL_STATUS)[number]);
    const notes = req.body?.notes === undefined ? current.notes : text(req.body.notes, 4000) || null;
    const updated = await tx.proposalRequest.update({ where: { id }, data: { status, notes } });
    await audit(tx, { actorId: req.user!.userId, action: "PROPOSAL_UPDATED", targetType: "PROPOSAL", targetId: id, reason: "Updated by super admin", before: { status: current.status }, after: { status } });
    return updated;
  });
  res.json({ record });
});
