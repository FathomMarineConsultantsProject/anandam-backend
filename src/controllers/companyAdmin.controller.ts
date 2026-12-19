import { Prisma } from "@prisma/client";
import { companyStatus, newCompanyCode } from "../services/company.service";
import { monthPeriod, periodOf, reportHistory, wellbeingReport, writeReportPdf } from "../services/companyReport.service";
import { activeAdminCompany, adminCompany, benefitsOf, INVITE_DAYS, inviteLinkOf, LOW_TOKEN_LIMIT, planList, syncAdminRoles } from "../services/fleetcare.service";
import { prisma, serializable } from "../services/platform.service";
import { audit, notifyAdmins } from "../services/records";
import { creditTokensInTransaction } from "../services/token.service";
import { handled } from "../utils/handled";
import { mailAvailable, sendCompanyInviteEmail } from "../utils/mailer";
import { DAY, EXPORT_LIMIT, EMAIL_RE, fail, found, optionalOf, pageOf, paging, searchTerm, sendCsv, text } from "./superadmin/shared";
import { userType, userTypeWhere } from "./superadmin/people";

const COMPANY_ALLOCATION = "COMPANY_ALLOCATION";
const MAX_INVITES = 25;
const MAX_ALLOCATION_USERS = 200;
const RESEND_GAP_MS = 60000;
const MAX_SENDS = 10;

const mine = (req: any) => adminCompany(req.user!.userId, req.query?.companyId);
const mineActive = (req: any) => activeAdminCompany(req.user!.userId, req.query?.companyId);

export const overview = handled(async (req, res) => {
  const company = await mineActive(req);
  const period = periodOf(req.query);
  const report = await wellbeingReport(company.id, period, "overview");
  const allocated = await prisma.companyTokenAllocation.aggregate({ where: { companyId: company.id }, _sum: { total: true } });
  res.json({
    ...report,
    kpis: {
      ...report.kpis,
      tokensReceived: company.includedTokens, tokensAllocated: allocated._sum.total || 0, tokensAvailable: company.tokenBalance,
    },
  });
});

function memberType(user: { fam: boolean }) {
  return user.fam ? "FAMILY" : "CREW";
}

export const listUsers = handled(async (req, res) => {
  const company = await mineActive(req);
  const { page, limit, skip, take } = paging(req.query);
  const q = searchTerm(req.query);
  const type = optionalOf(req.query.type, ["ALL", "CREW", "FAMILY"] as const) || "ALL";
  const family = userTypeWhere("FAMILY");
  const and: Prisma.UserWhereInput[] = [{ companyId: company.id, status: { not: "REMOVED" } }];
  if (q) and.push({ OR: [{ fullName: q }, { email: q }] });
  if (type === "FAMILY") and.push(family);
  if (type === "CREW") and.push({ NOT: family });
  const where: Prisma.UserWhereInput = { AND: and };
  const base: Prisma.UserWhereInput = { companyId: company.id, status: { not: "REMOVED" } };
  const [rows, total, all, familyCount, low] = await Promise.all([
    prisma.user.findMany({ where, skip, take, orderBy: { companyJoinedAt: "desc" }, select: { id: true, fullName: true, email: true, status: true, role: true, rank: true, vessel: true, familyMembership: { select: { role: true } }, companyJoinedAt: true, tokenWallet: { select: { balance: true } } } }),
    prisma.user.count({ where }),
    prisma.user.count({ where: base }),
    prisma.user.count({ where: { AND: [base, family] } }),
    prisma.user.count({ where: { ...base, OR: [{ tokenWallet: { is: { balance: { lt: LOW_TOKEN_LIMIT } } } }, { tokenWallet: { is: null } }] } }),
  ]);
  const familyIds = new Set((await prisma.user.findMany({ where: { AND: [{ id: { in: rows.map((row) => row.id) } }, family] }, select: { id: true } })).map((item) => item.id));
  const given = await prisma.companyTokenAllocationUser.groupBy({ by: ["userId"], where: { companyId: company.id, userId: { in: rows.map((row) => row.id) } }, _sum: { amount: true } });
  const allocated = new Map(given.map((item) => [item.userId, item._sum.amount || new Prisma.Decimal(0)]));
  res.json({
    ...pageOf(rows.map((row) => ({
      id: row.id, name: row.fullName, email: row.email, status: row.status, memberType: memberType({ fam: familyIds.has(row.id) }), userType: userType(row),
      tokensAllocated: allocated.get(row.id) ?? 0, tokensLeft: row.tokenWallet?.balance ?? 0, joinedAt: row.companyJoinedAt,
    })), total, page, limit),
    stats: { totalMembers: all, crewMembers: all - familyCount, familyMembers: familyCount, lowTokens: low, lowTokenLimit: LOW_TOKEN_LIMIT },
  });
});

export const getUser = handled(async (req, res) => {
  const company = await mineActive(req);
  const id = String(req.params.id);
  const member = await prisma.user.findFirst({
    where: { id, companyId: company.id, status: { not: "REMOVED" } },
    select: { id: true, fullName: true, email: true, status: true, role: true, rank: true, vessel: true, familyMembership: { select: { role: true } }, homeCountry: true, companyJoinedAt: true, createdAt: true, tokenWallet: { select: { balance: true } } },
  });
  if (!member) fail(404, "NOT_FOUND", "That person is not a member of your company.");
  const [isFamily, history, owned, linked] = await Promise.all([
    prisma.user.count({ where: { AND: [{ id }, userTypeWhere("FAMILY")] } }),
    prisma.companyTokenAllocationUser.findMany({ where: { companyId: company.id, userId: id }, take: 200, select: { amount: true, allocationId: true } }),
    prisma.family.findMany({ where: { ownerId: id }, select: { id: true, members: { select: { relation: true, joinedAt: true, user: { select: { fullName: true } } } }, invites: { where: { status: "PENDING" }, select: { email: true, relation: true } } } }),
    prisma.familyMember.findFirst({ where: { userId: id }, select: { relation: true, family: { select: { owner: { select: { fullName: true } } } } } }),
  ]);
  const dates = new Map((await prisma.companyTokenAllocation.findMany({ where: { id: { in: history.map((row) => row.allocationId) } }, select: { id: true, createdAt: true } })).map((item) => [item.id, item.createdAt]));
  const ordered = history.map((row) => ({ allocationId: row.allocationId, tokens: row.amount, date: dates.get(row.allocationId) ?? null })).sort((a, b) => (b.date?.getTime() ?? 0) - (a.date?.getTime() ?? 0));
  const total = history.reduce((sum, row) => sum.add(row.amount), new Prisma.Decimal(0));
  const connections = [
    ...owned.flatMap((family) => family.members.map((item) => ({ name: item.user.fullName, relation: item.relation, joined: true, joinedAt: item.joinedAt }))),
    ...owned.flatMap((family) => family.invites.map((item) => ({ name: item.email, relation: item.relation, joined: false, joinedAt: null }))),
  ];
  res.json({
    id: member.id, name: member.fullName, email: member.email, status: member.status, country: member.homeCountry, memberType: memberType({ fam: isFamily > 0 }), userType: userType(member),
    memberSince: member.companyJoinedAt ?? member.createdAt, tokensLeft: member.tokenWallet?.balance ?? 0,
    tokens: { totalAllocated: total, lastAllocationAt: ordered[0]?.date ?? null, history: ordered },
    family: { total: connections.length, connections, memberOf: linked ? { owner: linked.family.owner.fullName, relation: linked.relation } : null },
  });
});

const setMemberStatus = (status: "ACTIVE" | "SUSPENDED") => handled(async (req, res) => {
  const company = await mineActive(req);
  const id = String(req.params.id);
  const result = await serializable(async (tx) => {
    const member = await tx.user.findFirst({ where: { id, companyId: company.id, status: { not: "REMOVED" } }, select: { id: true, role: true, status: true } });
    if (!member) fail(404, "NOT_FOUND", "That person is not a member of your company.");
    if (member.role === "SUPER_ADMIN") fail(409, "CANNOT_CHANGE_ADMIN", "This account cannot be changed.");
    if (member.status !== status) {
      await tx.user.update({ where: { id }, data: { status, suspendedAt: status === "SUSPENDED" ? new Date() : null } });
      if (status === "SUSPENDED") await tx.refreshToken.deleteMany({ where: { userId: id } });
      await audit(tx, { actorId: req.user!.userId, action: status === "SUSPENDED" ? "ACCOUNT_SUSPENDED" : "ACCOUNT_REACTIVATED", targetType: "USER", targetId: id, reason: "Changed by company admin", before: { status: member.status }, after: { status } });
    }
    return { id, status, changed: member.status !== status };
  });
  res.json(result);
});

export const suspendUser = setMemberStatus("SUSPENDED");
export const reactivateUser = setMemberStatus("ACTIVE");

export const removeUser = handled(async (req, res) => {
  const company = await mineActive(req);
  const id = String(req.params.id);
  await serializable(async (tx) => {
    const member = await tx.user.findFirst({ where: { id, companyId: company.id }, select: { id: true } });
    if (!member) fail(404, "NOT_FOUND", "That person is not a member of your company.");
    await tx.user.update({ where: { id }, data: { companyId: null, companyJoinedAt: null } });
    await audit(tx, { actorId: req.user!.userId, action: "COMPANY_MEMBER_REMOVED", targetType: "COMPANY", targetId: company.id, reason: "Removed by company admin", after: { userId: id } });
  });
  res.json({ id, removed: true });
});

export const reports = handled(async (req, res) => {
  const company = await mineActive(req);
  res.json(await wellbeingReport(company.id, periodOf(req.query), "report"));
});

export const history = handled(async (req, res) => {
  const company = await mineActive(req);
  const rows = reportHistory(company, req.query);
  res.json({ rows, total: rows.length });
});

export const monthReport = handled(async (req, res) => {
  const company = await mineActive(req);
  res.json(await wellbeingReport(company.id, monthPeriod(req.params.period), "report"));
});

export const downloadReport = handled(async (req, res) => {
  const company = await mineActive(req);
  const period = periodOf(req.query);
  const report = await wellbeingReport(company.id, period, "report");
  writeReportPdf(res, company, report, `fleet-wellbeing-report-${period.from.toISOString().slice(0, 10)}`);
});

export const downloadMonthReport = handled(async (req, res) => {
  const company = await mineActive(req);
  const period = monthPeriod(req.params.period);
  const report = await wellbeingReport(company.id, period, "report");
  writeReportPdf(res, company, report, `fleet-wellbeing-report-${String(req.params.period)}`);
});

export const tokenSummary = handled(async (req, res) => {
  const company = await mineActive(req);
  const allocated = await prisma.companyTokenAllocation.aggregate({ where: { companyId: company.id }, _sum: { total: true } });
  res.json({ received: company.includedTokens, allocated: allocated._sum.total || 0, available: company.tokenBalance, lastReceivedAt: company.lastTokensAt ?? company.startDate });
});

const requestReference = (id: string) => `TRQ-${id.slice(0, 6).toUpperCase()}`;
const reference = (id: string) => `ALC-${id.slice(0, 8).toUpperCase()}`;

function allocationWhere(companyId: string, query: any): Prisma.CompanyTokenAllocationWhereInput {
  const and: Prisma.CompanyTokenAllocationWhereInput[] = [{ companyId }];
  const q = String(query.q || "").trim().slice(0, 100);
  if (q) and.push({ OR: [{ id: { startsWith: q.toLowerCase().replace(/^alc-/, "") } }, { firstRecipient: { contains: q, mode: "insensitive" } }] });
  const range = String(query.range || "all").toLowerCase();
  const days = ({ last_7_days: 7, last_30_days: 30, last_90_days: 90 } as Record<string, number>)[range];
  if (days) and.push({ createdAt: { gte: new Date(Date.now() - days * DAY) } });
  if (range === "custom") {
    const from = new Date(String(query.from || ""));
    const to = new Date(String(query.to || ""));
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) fail(422, "INVALID_DATE", "Custom range needs valid from and to dates.");
    and.push({ createdAt: { gte: from, lt: new Date(to.getTime() + DAY) } });
  }
  return { AND: and };
}

async function presentAllocations(rows: Prisma.CompanyTokenAllocationGetPayload<{}>[]) {
  const people = await prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((row) => row.allocatedById))] } }, select: { id: true, fullName: true } });
  const names = new Map(people.map((person) => [person.id, person.fullName]));
  return rows.map((row) => ({
    id: row.id, reference: reference(row.id), createdAt: row.createdAt, userCount: row.userCount, perUser: row.perUser, total: row.total,
    recipients: row.userCount === 1 ? row.firstRecipient || "1 user" : `${row.userCount} users`, allocatedBy: names.get(row.allocatedById) || "Company admin",
  }));
}

export const listAllocations = handled(async (req, res) => {
  const company = await mineActive(req);
  const { page, limit, skip, take } = paging(req.query);
  const where = allocationWhere(company.id, req.query);
  const [rows, total] = await Promise.all([
    prisma.companyTokenAllocation.findMany({ where, skip, take, orderBy: { createdAt: "desc" } }),
    prisma.companyTokenAllocation.count({ where }),
  ]);
  res.json(pageOf(await presentAllocations(rows), total, page, limit));
});

export const exportAllocations = handled(async (req, res) => {
  const company = await mineActive(req);
  const rows = await prisma.companyTokenAllocation.findMany({ where: allocationWhere(company.id, req.query), take: EXPORT_LIMIT, orderBy: { createdAt: "desc" } });
  sendCsv(res, "token-allocations", [
    ["Allocation", (row) => row.reference], ["Date", (row) => row.createdAt], ["Recipients", (row) => row.recipients],
    ["Tokens per user", (row) => row.perUser], ["Total tokens", (row) => row.total], ["Allocated by", (row) => row.allocatedBy],
  ], await presentAllocations(rows));
});

export const getAllocation = handled(async (req, res) => {
  const company = await mineActive(req);
  const row = found(await prisma.companyTokenAllocation.findFirst({ where: { id: String(req.params.id), companyId: company.id } }), "Allocation");
  const recipients = await prisma.companyTokenAllocationUser.findMany({ where: { allocationId: row.id }, orderBy: { userName: "asc" }, select: { userId: true, userName: true, amount: true } });
  res.json({ record: (await presentAllocations([row]))[0], recipients });
});

function tokenAmount(value: unknown, label: string) {
  const raw = String(value ?? "").trim();
  if (!/^\d{1,7}(\.\d{1,6})?$/.test(raw) || Number(raw) <= 0) return fail(422, "INVALID_AMOUNT", `${label} must be a number above 0, with at most 6 decimals.`);
  return new Prisma.Decimal(raw);
}

export const allocateTokens = handled(async (req, res) => {
  const adminId = req.user!.userId;
  const company = await mineActive(req);
  const ids = Array.isArray(req.body?.userIds) ? [...new Set<string>(req.body.userIds.map((item: unknown) => text(item, 80)).filter(Boolean))] : [];
  if (!ids.length || ids.length > MAX_ALLOCATION_USERS) fail(422, "INVALID_LIST", `Choose 1 to ${MAX_ALLOCATION_USERS} members.`);
  const amount = tokenAmount(req.body?.amount, "Tokens per member");
  const total = amount.mul(ids.length);
  const result = await serializable(async (tx) => {
    const fresh = found(await tx.company.findUnique({ where: { id: company.id } }), "Company");
    if (companyStatus(fresh) !== "ACTIVE") fail(409, "COMPANY_NOT_ACTIVE", "This company plan is not active.");
    const members = await tx.user.findMany({ where: { id: { in: ids }, companyId: company.id, status: { not: "REMOVED" } }, select: { id: true, fullName: true } });
    if (members.length !== ids.length) fail(404, "USER_NOT_FOUND", "You can only allocate tokens to members of your company.");
    if (fresh.tokenBalance.lt(total)) fail(409, "INSUFFICIENT_TOKENS", "Your company does not have enough tokens for this allocation.", { available: fresh.tokenBalance, needed: total });
    const recent = await tx.companyTokenAllocation.findFirst({
      where: { companyId: company.id, allocatedById: adminId, perUser: amount, userCount: ids.length, createdAt: { gte: new Date(Date.now() - 10000) } }, select: { id: true },
    });
    if (recent) fail(409, "DUPLICATE_REQUEST", "This allocation was just submitted. Please wait a moment before trying again.");
    const allocation = await tx.companyTokenAllocation.create({
      data: { companyId: company.id, allocatedById: adminId, perUser: amount, userCount: members.length, total, firstRecipient: members[0].fullName },
    });
    await tx.companyTokenAllocationUser.createMany({ data: members.map((member) => ({ allocationId: allocation.id, companyId: company.id, userId: member.id, userName: member.fullName, amount })) });
    for (const member of members) {
      await creditTokensInTransaction(tx, { userId: member.id, amount, featureKey: COMPANY_ALLOCATION, referenceId: allocation.id, reason: `Allocated by ${company.name}`, source: "ADMIN" });
    }
    const updated = await tx.company.update({ where: { id: company.id }, data: { tokenBalance: { decrement: total } } });
    await audit(tx, { actorId: adminId, action: "COMPANY_TOKENS_ALLOCATED", targetType: "COMPANY", targetId: company.id, reason: "Allocated by company admin", after: { allocationId: allocation.id, members: members.length, perUser: amount, total } });
    return { allocation, available: updated.tokenBalance };
  });
  res.status(201).json({ record: (await presentAllocations([result.allocation]))[0], available: result.available });
});

export const listTokenRequests = handled(async (req, res) => {
  const company = await mineActive(req);
  const { page, limit, skip, take } = paging(req.query);
  const where = { companyId: company.id };
  const [rows, total] = await Promise.all([
    prisma.companyTokenRequest.findMany({ where, skip, take, orderBy: { createdAt: "desc" } }),
    prisma.companyTokenRequest.count({ where }),
  ]);
  res.json(pageOf(rows.map((row) => ({ ...row, reference: requestReference(row.id) })), total, page, limit));
});

export const requestTokens = handled(async (req, res) => {
  const company = await mineActive(req);
  const tokens = tokenAmount(req.body?.tokens, "Tokens requested");
  const note = text(req.body?.note ?? req.body?.message, 1000) || null;
  const record = await serializable(async (tx) => {
    const open = await tx.companyTokenRequest.count({ where: { companyId: company.id, status: "PENDING" } });
    if (open >= 3) fail(409, "TOO_MANY_REQUESTS", "You already have open token requests. Anandüm will get back to you.");
    const created = await tx.companyTokenRequest.create({ data: { companyId: company.id, requestedById: req.user!.userId, tokens, note } });
    await notifyAdmins(tx, "INVITATION_RECEIVED", "Token request", `${company.name} asked for ${tokens.toString()} more tokens.`, "COMPANY_TOKEN_REQUEST", created.id);
    return created;
  });
  res.status(201).json({ record: { ...record, reference: requestReference(record.id) } });
});

const PLAN_INCLUSIONS = ["Marketplace access", "Mood and Day check-ins", "Work & Rest records", "Fitness", "Blogs & Library", "AI wellness tools", "Company token balance for crew allocation"];

const INVITE_STATUS = ["PENDING", "ACCEPTED", "EXPIRED", "CANCELLED"] as const;
const INVITE_TYPES = ["USER", "FAMILY"] as const;

type InviteRow = Prisma.CompanyInviteGetPayload<{}>;
const inviteStatus = (row: { status: string; expiresAt: Date }) => (row.status === "PENDING" && row.expiresAt.getTime() < Date.now() ? "EXPIRED" : row.status);
const presentInvite = (row: InviteRow) => ({
  id: row.id, name: row.name, email: row.email, invitedAs: row.invitedAs, message: row.message, status: inviteStatus(row),
  sentAt: row.lastSentAt, expiresAt: row.expiresAt, sentCount: row.sentCount, createdAt: row.createdAt, acceptedAt: row.acceptedAt, cancelledAt: row.revokedAt,
});
const expiryFrom = (from: Date) => new Date(from.getTime() + INVITE_DAYS * DAY);

export const listInvites = handled(async (req, res) => {
  const company = await mineActive(req);
  const { page, limit, skip, take } = paging(req.query);
  const q = searchTerm(req.query);
  const status = optionalOf(req.query.status, INVITE_STATUS);
  const type = optionalOf(req.query.type, INVITE_TYPES);
  const now = new Date();
  const and: Prisma.CompanyInviteWhereInput[] = [{ companyId: company.id }];
  if (status === "PENDING") and.push({ status: "PENDING", expiresAt: { gte: now } });
  else if (status === "EXPIRED") and.push({ status: "PENDING", expiresAt: { lt: now } });
  else if (status) and.push({ status });
  if (type) and.push({ invitedAs: type });
  if (q) and.push({ OR: [{ email: q }, { name: q }] });
  const where: Prisma.CompanyInviteWhereInput = { AND: and };
  const base = { companyId: company.id };
  const [rows, total, all, pending, expired, accepted, cancelled] = await Promise.all([
    prisma.companyInvite.findMany({ where, skip, take, orderBy: { lastSentAt: "desc" } }),
    prisma.companyInvite.count({ where }),
    prisma.companyInvite.count({ where: base }),
    prisma.companyInvite.count({ where: { ...base, status: "PENDING", expiresAt: { gte: now } } }),
    prisma.companyInvite.count({ where: { ...base, status: "PENDING", expiresAt: { lt: now } } }),
    prisma.companyInvite.count({ where: { ...base, status: "ACCEPTED" } }),
    prisma.companyInvite.count({ where: { ...base, status: "CANCELLED" } }),
  ]);
  res.json({ ...pageOf(rows.map(presentInvite), total, page, limit), stats: { total: all, pending, accepted, expired, cancelled } });
});

export const getInvite = handled(async (req, res) => {
  const company = await mineActive(req);
  res.json({ record: presentInvite(await ownInvite(req, company.id)) });
});

async function deliver(company: { name: string; code: string }, inviter: string, invite: { email: string; name: string | null; message: string | null }) {
  if (!mailAvailable()) return false;
  try {
    await sendCompanyInviteEmail(invite.email, { name: invite.name || invite.email.split("@")[0], company: company.name, inviter, link: inviteLinkOf(company.code), message: invite.message });
    return true;
  } catch (error) {
    console.error("Company invite email failed:", error);
    return false;
  }
}

export const sendInvites = handled(async (req, res) => {
  const company = await mineActive(req);
  const body = req.body || {};
  const raw: { email: unknown; name?: unknown; invitedAs?: unknown; message?: unknown }[] = Array.isArray(body.invites) ? body.invites : Array.isArray(body.emails) ? body.emails.map((email: unknown) => ({ email })) : [];
  if (!raw.length || raw.length > MAX_INVITES) fail(422, "INVALID_LIST", `Invite 1 to ${MAX_INVITES} people at a time.`);
  const admin = await prisma.user.findUnique({ where: { id: req.user!.userId }, select: { fullName: true } });
  const inviter = admin?.fullName || company.adminName || "Your company admin";
  const sharedType = body.invitedAs;
  const sharedMessage = text(body.message, 500) || null;
  const results: { email: string; status: string; emailSent?: boolean; id?: string }[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const email = text(item?.email, 254).toLowerCase();
    if (!EMAIL_RE.test(email)) { results.push({ email: email || "", status: "INVALID_EMAIL" }); continue; }
    if (seen.has(email)) continue;
    seen.add(email);
    const name = text(item?.name, 120) || null;
    const asRaw = String(item?.invitedAs ?? sharedType ?? "USER").toUpperCase().replace("FAMILY_MEMBER", "FAMILY");
    if (!(INVITE_TYPES as readonly string[]).includes(asRaw)) { results.push({ email, status: "INVALID_TYPE" }); continue; }
    const message = text(item?.message, 500) || sharedMessage;
    const member = await prisma.user.findFirst({ where: { email: { equals: email, mode: "insensitive" }, companyId: company.id }, select: { id: true } });
    if (member) { results.push({ email, status: "ALREADY_MEMBER" }); continue; }
    const existing = await prisma.companyInvite.findUnique({ where: { companyId_email: { companyId: company.id, email } } });
    if (existing && inviteStatus(existing) === "PENDING" && Date.now() - existing.lastSentAt.getTime() < RESEND_GAP_MS) { results.push({ email, status: "RECENTLY_SENT" }); continue; }
    const now = new Date();
    const data = { invitedAs: asRaw, message, expiresAt: expiryFrom(now), status: "PENDING", revokedAt: null, lastSentAt: now };
    const saved = existing
      ? await prisma.companyInvite.update({ where: { id: existing.id }, data: { ...data, name: name ?? existing.name, sentCount: { increment: 1 } } })
      : await prisma.companyInvite.create({ data: { ...data, companyId: company.id, invitedById: req.user!.userId, email, name } });
    results.push({ email, status: "SENT", id: saved.id, emailSent: await deliver(company, inviter, saved) });
  }
  res.status(201).json({ results });
});

async function ownInvite(req: any, companyId: string) {
  return found(await prisma.companyInvite.findFirst({ where: { id: String(req.params.id), companyId } }), "Invitation");
}

export const resendInvite = handled(async (req, res) => {
  const company = await mineActive(req);
  const invite = await ownInvite(req, company.id);
  const shown = inviteStatus(invite);
  if (shown !== "PENDING" && shown !== "EXPIRED") fail(409, "NOT_PENDING", "Only pending or expired invitations can be resent.");
  if (invite.sentCount >= MAX_SENDS) fail(429, "TOO_MANY_REQUESTS", "This invitation has been sent too many times.");
  if (Date.now() - invite.lastSentAt.getTime() < RESEND_GAP_MS) fail(429, "TOO_MANY_REQUESTS", "Please wait a minute before resending.");
  const admin = await prisma.user.findUnique({ where: { id: req.user!.userId }, select: { fullName: true } });
  const record = await prisma.companyInvite.update({ where: { id: invite.id }, data: { lastSentAt: new Date(), expiresAt: expiryFrom(new Date()), sentCount: { increment: 1 } } });
  res.json({ record: presentInvite(record), emailSent: await deliver(company, admin?.fullName || "Your company admin", record) });
});

export const cancelInvite = handled(async (req, res) => {
  const company = await mineActive(req);
  const invite = await ownInvite(req, company.id);
  if (inviteStatus(invite) !== "PENDING") fail(409, "NOT_PENDING", "Only pending invitations can be cancelled.");
  res.json({ record: presentInvite(await prisma.companyInvite.update({ where: { id: invite.id }, data: { status: "CANCELLED", revokedAt: new Date() } })) });
});

export const getPlan = handled(async (req, res) => {
  const company = await mine(req);
  const [members, plans] = await Promise.all([prisma.user.count({ where: { companyId: company.id, status: { not: "REMOVED" } } }), planList()]);
  const current = plans.find((item) => item.plan === company.plan);
  res.json({
    company: { name: company.name, industry: company.industry, location: company.location, registeredAddress: company.registeredAddress, website: company.website, email: company.email, phone: company.phone, joinedAt: company.createdAt, activatedAt: company.startDate },
    admin: { name: company.adminName, designation: company.adminDesignation, email: company.adminEmail, phone: company.adminPhone },
    plan: {
      plan: company.plan, name: current?.name ?? company.plan, perBerthMonthly: company.perBerthMonthly, currency: company.currency, subscriptionAmount: company.subscriptionAmount,
      billingCycle: company.billingCycle, startDate: company.startDate, expiryDate: company.expiryDate, renewalDate: company.renewalDate, paymentStatus: company.paymentStatus, status: companyStatus(company),
    },
    coverage: {
      vessels: company.vessels, berths: company.berths, linked: members, coverageLeft: Math.max(0, company.berths - members),
      crewEligibility: `${company.berths} berths across ${company.vessels} vessels`, familyAccess: company.plan !== "ESSENTIAL",
    },
    tokens: { included: company.includedTokens, available: company.tokenBalance },
    benefits: benefitsOf(company.plan),
    inclusions: PLAN_INCLUSIONS.map((label) => ({ label, included: true })),
    inviteLink: inviteLinkOf(company.code),
  });
});

export const updateProfile = handled(async (req, res) => {
  const company = await mine(req);
  const body = req.body || {};
  const data: Prisma.CompanyUpdateInput = {};
  const set = (key: "registeredAddress" | "location" | "website" | "phone" | "industry" | "adminName" | "adminDesignation" | "adminPhone", max: number) => {
    if (body[key] !== undefined) data[key] = text(body[key], max) || null;
  };
  set("registeredAddress", 500); set("location", 200); set("website", 200); set("phone", 40); set("industry", 120);
  set("adminName", 120); set("adminDesignation", 120); set("adminPhone", 40);
  if (body.country !== undefined) data.location = text(body.country, 200) || null;
  if (!Object.keys(data).length) fail(422, "NOTHING_TO_SAVE", "Send at least one profile field.");
  const row = await prisma.company.update({ where: { id: company.id }, data });
  res.json({ saved: true, company: { registeredAddress: row.registeredAddress, location: row.location, website: row.website, phone: row.phone, industry: row.industry, adminName: row.adminName, adminDesignation: row.adminDesignation, adminPhone: row.adminPhone } });
});

export const getInviteLink = handled(async (req, res) => {
  const company = await mineActive(req);
  res.json({ code: company.code, link: inviteLinkOf(company.code) });
});

export const regenerateInviteLink = handled(async (req, res) => {
  const company = await mineActive(req);
  const updated = await serializable(async (tx) => {
    const next = await tx.company.update({ where: { id: company.id }, data: { code: await newCompanyCode(tx, company.name) } });
    await audit(tx, { actorId: req.user!.userId, action: "COMPANY_LINK_REGENERATED", targetType: "COMPANY", targetId: company.id, reason: "Regenerated by company admin" });
    return next;
  });
  res.json({ code: updated.code, link: inviteLinkOf(updated.code) });
});

export const activateAdmin = handled(async (req, res) => {
  const token = text(req.body?.token, 100);
  if (!token) fail(422, "MISSING_FIELD", "Activation token is required.");
  const userId = req.user!.userId;
  const company = await serializable(async (tx) => {
    const match = await tx.company.findUnique({ where: { adminActivationToken: token } });
    if (!match) return fail(404, "INVALID_TOKEN", "This activation link is not valid anymore.");
    const user = found(await tx.user.findUnique({ where: { id: userId }, select: { email: true, companyId: true, role: true, status: true } }), "User");
    if ((user.role !== "USER" && user.role !== "COMPANY_ADMIN") || user.status === "REMOVED") fail(403, "NOT_ALLOWED", "This account cannot become a company admin.");
    if (user.email.toLowerCase() !== (match.adminEmail || "").toLowerCase()) fail(403, "WRONG_ACCOUNT", "Sign in with the email address your company approved.");
    if (user.companyId && user.companyId !== match.id) fail(409, "ALREADY_LINKED", "This account belongs to another company.");
    const updated = await tx.company.update({ where: { id: match.id }, data: { adminUserId: userId, adminActivationToken: null } });
    if (user.companyId) await tx.user.update({ where: { id: userId }, data: { companyId: null, companyJoinedAt: null } });
    await syncAdminRoles(tx, [match.adminUserId, userId]);
    await audit(tx, { actorId: userId, action: "COMPANY_ADMIN_ACTIVATED", targetType: "COMPANY", targetId: match.id, reason: "Admin activated their account" });
    return updated;
  });
  res.json({ company: { id: company.id, name: company.name, plan: company.plan } });
});
