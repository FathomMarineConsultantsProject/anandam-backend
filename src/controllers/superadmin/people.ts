import { Prisma, UserRole } from "@prisma/client";
import { removeAccount } from "../../services/account.service";
import { linkUsers } from "../../services/company.service";
import { prisma, serializable, type Tx } from "../../services/platform.service";
import { audit } from "../../services/records";
import { creditTokensInTransaction } from "../../services/token.service";
import { handled } from "../../utils/handled";
import { EXPORT_LIMIT, fail, found, need, oneOf, optionalOf, paging, pageOf, searchTerm, sendCsv, text } from "./shared";

export const ADMIN_GRANT = "ADMIN_GRANT";
const MAX_GRANT = 100000;
const MAX_BULK = 100;
const ACTIVE_WINDOW_DAYS = 30;
const USER_TYPES = ["SEAFARER", "FAMILY", "INDIVIDUAL", "PRACTITIONER", "RESORT_OWNER", "SUPER_ADMIN"] as const;

const seafarerWhere: Prisma.UserWhereInput = { OR: [{ AND: [{ rank: { not: null } }, { rank: { not: "" } }] }, { AND: [{ vessel: { not: null } }, { vessel: { not: "" } }] }] };
const MEMBER_ROLES: UserRole[] = ["USER", "COMPANY_ADMIN"];
const familyWhere: Prisma.UserWhereInput = { familyMembership: { is: { role: { not: "OWNER" } } } };

export function userTypeWhere(type: (typeof USER_TYPES)[number]): Prisma.UserWhereInput {
  if (type === "PRACTITIONER" || type === "RESORT_OWNER" || type === "SUPER_ADMIN") return { role: type };
  if (type === "SEAFARER") return { role: { in: MEMBER_ROLES }, ...seafarerWhere };
  if (type === "FAMILY") return { role: { in: MEMBER_ROLES }, NOT: seafarerWhere, ...familyWhere };
  return { role: { in: MEMBER_ROLES }, NOT: [seafarerWhere, familyWhere] };
}

export function userType(user: { role: UserRole; rank: string | null; vessel: string | null; familyMembership: { role: string } | null }) {
  if (user.role !== "USER" && user.role !== "COMPANY_ADMIN") return user.role;
  if (user.rank || user.vessel) return "SEAFARER";
  return user.familyMembership && user.familyMembership.role !== "OWNER" ? "FAMILY" : "INDIVIDUAL";
}

async function companiesById(ids: (string | null)[]) {
  const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (!wanted.length) return new Map<string, { id: string; name: string; plan: string }>();
  const rows = await prisma.company.findMany({ where: { id: { in: wanted } }, select: { id: true, name: true, plan: true } });
  return new Map(rows.map((row) => [row.id, row]));
}

function userWhere(query: any): Prisma.UserWhereInput {
  const q = searchTerm(query);
  const role = optionalOf(query.filter, Object.values(UserRole));
  const type = optionalOf(query.type, USER_TYPES);
  const status = optionalOf(query.status, ["ACTIVE", "SUSPENDED"] as const);
  const assigned = optionalOf(query.assigned, ["ASSIGNED", "UNASSIGNED"] as const);
  const and: Prisma.UserWhereInput[] = [{ status: status ?? { not: "REMOVED" } }];
  if (q) and.push({ OR: [{ fullName: q }, { email: q }] });
  if (role) and.push({ role });
  if (type) and.push(userTypeWhere(type));
  if (query.companyId) and.push({ companyId: String(query.companyId) });
  if (assigned) and.push({ companyId: assigned === "ASSIGNED" ? { not: null } : null });
  return { AND: and };
}

const listSelect = {
  id: true, fullName: true, email: true, role: true, status: true, createdAt: true, companyId: true, rank: true, vessel: true,
  contactNumber: true, homeCountry: true,
  familyMembership: { select: { role: true } },
  tokenWallet: { select: { balance: true } },
} satisfies Prisma.UserSelect;

async function presentUsers(users: Prisma.UserGetPayload<{ select: typeof listSelect }>[]) {
  const companies = await companiesById(users.map((user) => user.companyId));
  return users.map(({ familyMembership, rank, vessel, companyId, ...user }) => ({
    ...user,
    userType: userType({ role: user.role, rank, vessel, familyMembership }),
    company: (companyId && companies.get(companyId)) || null,
  }));
}

async function userStats() {
  const present = { status: { not: "REMOVED" } };
  const since = new Date(Date.now() - ACTIVE_WINDOW_DAYS * 86400000);
  const [total, active, linked] = await Promise.all([
    prisma.user.count({ where: present }),
    prisma.userPresence.count({ where: { lastSeenAt: { gte: since } } }),
    prisma.user.count({ where: { ...present, companyId: { not: null } } }),
  ]);
  return { total, active, companyLinked: linked, independent: total - linked };
}

export const listUsers = handled(async (req, res) => {
  const { page, limit, skip, take } = paging(req.query);
  const where = userWhere(req.query);
  const [users, total, stats] = await Promise.all([
    prisma.user.findMany({ where, skip, take, orderBy: { createdAt: "desc" }, select: listSelect }),
    prisma.user.count({ where }),
    userStats(),
  ]);
  res.json({ ...pageOf(await presentUsers(users), total, page, limit), stats });
});

export const exportUsers = handled(async (req, res) => {
  const users = await prisma.user.findMany({ where: userWhere(req.query), take: EXPORT_LIMIT, orderBy: { createdAt: "desc" }, select: listSelect });
  sendCsv(res, "users", [
    ["Name", (row) => row.fullName], ["Email", (row) => row.email], ["User type", (row) => row.userType],
    ["Company", (row) => row.company?.name || "Independent"], ["Available tokens", (row) => row.tokenWallet?.balance ?? 0],
    ["Phone", (row) => row.contactNumber], ["Country", (row) => row.homeCountry], ["Joined", (row) => row.createdAt], ["Status", (row) => row.status],
  ], await presentUsers(users));
});

export const getUser = handled(async (req, res) => {
  const id = String(req.params.id);
  const user = found(await prisma.user.findFirst({
    where: { id, status: { not: "REMOVED" } },
    select: {
      ...listSelect, suspendedAt: true, companyJoinedAt: true,
      familyMembership: { select: { role: true, relation: true, familyId: true } },
      siteAccessPass: { select: { startsAt: true, endsAt: true } },
      tokenTransactions: { orderBy: { createdAt: "desc" }, take: 30, select: { id: true, type: true, amount: true, balanceAfter: true, featureKey: true, reason: true, createdAt: true } },
    },
  }), "User");
  const { familyMembership, rank, vessel, companyId, companyJoinedAt, ...rest } = user;
  const [requestsSent, requestsReceived, programmeRegistrations, resortBookings, company, family, audits] = await Promise.all([
    prisma.marketplaceEnquiry.count({ where: { userId: id } }),
    prisma.marketplaceEnquiry.count({ where: { practitioner: { userId: id } } }),
    prisma.programmeEnrolment.count({ where: { userId: id, status: { not: "CANCELLED" } } }),
    prisma.resortReservation.count({ where: { OR: [{ userId: id }, { guestEmail: { equals: user.email, mode: "insensitive" } }] } }),
    companyId ? prisma.company.findUnique({ where: { id: companyId }, select: { id: true, name: true, plan: true } }) : null,
    familyMembership
      ? prisma.familyMember.findMany({ where: { familyId: familyMembership.familyId, userId: { not: id } }, select: { relation: true, role: true, user: { select: { id: true, fullName: true, email: true } } } })
      : [],
    prisma.adminAuditLog.findMany({ where: { targetType: "USER", targetId: id }, orderBy: { createdAt: "desc" }, take: 50 }),
  ]);
  res.json({
    record: {
      ...rest,
      userType: userType({ role: user.role, rank, vessel, familyMembership }),
      rank, vessel,
      profileOnFile: Boolean(rank || vessel),
      company: company ? { ...company, joinedAt: companyJoinedAt } : null,
      familyConnections: family,
      requestsSent, requestsReceived,
      marketplaceActivity: { consultationEnquiries: requestsSent, programmeRegistrations, resortBookings },
    },
    audit: audits,
  });
});

const userIds = (value: unknown) => {
  if (!Array.isArray(value)) return fail(422, "INVALID_LIST", "Choose at least one user.");
  const ids = [...new Set(value.map((item) => text(item, 80)).filter(Boolean))];
  if (!ids.length || ids.length > MAX_BULK) return fail(422, "INVALID_LIST", `Choose 1 to ${MAX_BULK} users.`);
  return ids;
};

function grantInput(body: any) {
  const raw = String(body?.amount ?? "").trim();
  if (!/^\d+(\.\d{1,2})?$/.test(raw) || Number(raw) <= 0 || Number(raw) > MAX_GRANT) {
    fail(400, "INVALID_TOKEN_AMOUNT", `Enter between 0.01 and ${MAX_GRANT} tokens, with at most 2 decimals.`);
  }
  const given = body?.reason === undefined ? null : String(body.reason).trim();
  if (given !== null && (given.length < 3 || given.length > 500)) fail(400, "REASON_REQUIRED", "Add a short reason for the audit log.");
  const requestId = String(body?.requestId || "").trim();
  if (requestId.length < 8 || requestId.length > 100) fail(400, "REQUEST_ID_REQUIRED", "Please reload the page and try again.");
  return { amount: new Prisma.Decimal(raw), reason: given ?? "Added by super admin", requestId };
}

async function grant(tx: Tx, actorId: string, userId: string, input: ReturnType<typeof grantInput>) {
  const { amount, reason, requestId } = input;
  const user = await tx.user.findUnique({ where: { id: userId }, select: { id: true, status: true } });
  if (!user || user.status === "REMOVED") return fail(404, "NOT_FOUND", "User not found.");
  const done = await tx.tokenTransaction.findFirst({ where: { userId, featureKey: ADMIN_GRANT, referenceId: requestId } });
  if (done) {
    if (!done.amount.equals(amount)) return fail(409, "REQUEST_REUSED", "Please reload the page and try again.");
    const wallet = await tx.tokenWallet.findUniqueOrThrow({ where: { userId } });
    return { balance: wallet.balance, duplicate: true };
  }
  const wallet = await creditTokensInTransaction(tx, { userId, amount, featureKey: ADMIN_GRANT, referenceId: requestId, reason, source: "ADMIN" });
  await audit(tx, {
    actorId, action: "TOKENS_GRANTED", targetType: "USER", targetId: userId, reason,
    before: { balance: wallet.balance.minus(amount) }, after: { balance: wallet.balance, added: amount },
  });
  return { balance: wallet.balance, duplicate: false };
}

export const grantTokens = handled(async (req, res) => {
  const input = grantInput(req.body);
  const result = await serializable((tx) => grant(tx, req.user!.userId, String(req.params.id), input));
  res.status(result.duplicate ? 200 : 201).json(result);
});

export const bulkGrantTokens = handled(async (req, res) => {
  const ids = userIds(req.body?.userIds);
  const input = grantInput(req.body);
  const results = [];
  for (const userId of ids) {
    try {
      results.push({ userId, ok: true, ...(await serializable((tx) => grant(tx, req.user!.userId, userId, input))) });
    } catch (error: any) {
      if (!error?.code) console.error("bulk grant:", error);
      results.push({ userId, ok: false, message: error?.statusCode ? error.message : "Could not add tokens." });
    }
  }
  const succeeded = results.filter((item) => item.ok).length;
  res.status(succeeded ? 201 : 409).json({ succeeded, failed: results.length - succeeded, totalTokens: input.amount.mul(succeeded), results });
});

async function setStatus(actorId: string, ids: string[], status: "ACTIVE" | "SUSPENDED", reason: string) {
  return serializable(async (tx) => {
    if (ids.includes(actorId)) fail(409, "CANNOT_CHANGE_SELF", "You cannot change the status of your own account.");
    const users = await tx.user.findMany({ where: { id: { in: ids }, status: { not: "REMOVED" } }, select: { id: true, role: true, status: true } });
    if (users.length !== ids.length) fail(404, "NOT_FOUND", "One or more users could not be found.");
    if (users.some((user) => user.role === "SUPER_ADMIN")) fail(409, "CANNOT_CHANGE_ADMIN", "Super admin accounts cannot be suspended here.");
    const changing = users.filter((user) => user.status !== status);
    const changed = changing.map((user) => user.id);
    await tx.user.updateMany({ where: { id: { in: changed } }, data: { status, suspendedAt: status === "SUSPENDED" ? new Date() : null } });
    if (status === "SUSPENDED") await tx.refreshToken.deleteMany({ where: { userId: { in: changed } } });
    for (const user of changing) {
      await audit(tx, {
        actorId, action: status === "SUSPENDED" ? "ACCOUNT_SUSPENDED" : "ACCOUNT_REACTIVATED", targetType: "USER", targetId: user.id, reason,
        before: { status: user.status }, after: { status },
      });
    }
    return { status, changed: changed.length, unchanged: ids.length - changed.length };
  });
}

const reasonOf = (value: unknown, fallback: string) => text(value, 500) || fallback;

export const changeUserStatus = handled(async (req, res) => {
  const status = oneOf(req.body?.status, ["ACTIVE", "SUSPENDED"] as const, "Status");
  res.json(await setStatus(req.user!.userId, [String(req.params.id)], status, reasonOf(req.body?.reason, "Changed by super admin")));
});

export const bulkChangeStatus = handled(async (req, res) => {
  const ids = userIds(req.body?.userIds);
  const status = oneOf(req.body?.status, ["ACTIVE", "SUSPENDED"] as const, "Status");
  res.json(await setStatus(req.user!.userId, ids, status, reasonOf(req.body?.reason, "Changed by super admin")));
});

export const deleteUser = handled(async (req, res) => {
  res.json(await removeAccount(req.user!.userId, String(req.params.id), reasonOf(req.body?.reason, "Removed by super admin")));
});

export const assignCompany = handled(async (req, res) => {
  const ids = userIds(req.body?.userIds);
  const companyId = need(req.body?.companyId, "Company", 80);
  const result = await serializable(async (tx) => {
    const done = await linkUsers(tx, companyId, ids);
    await audit(tx, { actorId: req.user!.userId, action: "COMPANY_ASSIGNED", targetType: "COMPANY", targetId: companyId, reason: reasonOf(req.body?.reason, "Assigned by super admin"), after: { userIds: ids } });
    return done;
  });
  res.json({ companyId, assigned: result.linked, unchanged: ids.length - result.linked });
});

export const removeCompanyFromUser = handled(async (req, res) => {
  const id = String(req.params.id);
  await serializable(async (tx) => {
    const user = found(await tx.user.findUnique({ where: { id }, select: { companyId: true } }), "User");
    if (!user.companyId) fail(409, "NOT_ASSIGNED", "This user is not linked to a company.");
    await tx.user.update({ where: { id }, data: { companyId: null, companyJoinedAt: null } });
    await audit(tx, { actorId: req.user!.userId, action: "COMPANY_UNLINKED", targetType: "USER", targetId: id, reason: reasonOf(req.body?.reason, "Unlinked by super admin"), before: { companyId: user.companyId } });
  });
  res.json({ id, company: null });
});
