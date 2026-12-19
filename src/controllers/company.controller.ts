import { companyStatus, linkUsers, PLANS } from "../services/company.service";
import { CONTRACT_MONTHS, featureTable, inviteLinkOf, planList, quoteFor } from "../services/fleetcare.service";
import { prisma, serializable } from "../services/platform.service";
import { notifyAdmins } from "../services/records";
import { handled } from "../utils/handled";
import { fail, need, needEmail, oneOf, text, whole } from "./superadmin/shared";

const DAILY_PROPOSALS_PER_EMAIL = 3;
const DAILY_PROPOSALS_TOTAL = 200;

export const getPlans = handled(async (_req, res) => {
  res.json({ plans: await planList(), features: featureTable(), contractMonths: CONTRACT_MONTHS });
});

function quoteInput(body: any) {
  const months = whole(body?.contractMonths ?? 4, "Contract months", 1, 60);
  if (!(CONTRACT_MONTHS as readonly number[]).includes(months)) fail(422, "INVALID_VALUE", `Contract months must be one of ${CONTRACT_MONTHS.join(", ")}.`);
  return {
    plan: oneOf(body?.plan, PLANS, "Plan"),
    vessels: whole(body?.vessels, "Vessels", 1, 100000),
    crewPerVessel: whole(body?.crewPerVessel, "Crew per vessel", 1, 1000),
    contractMonths: months,
  };
}

export const quote = handled(async (req, res) => {
  res.json({ quote: await quoteFor(quoteInput(req.body)) });
});

export const createProposal = handled(async (req, res) => {
  const body = req.body || {};
  const input = quoteInput(body);
  const calculated = await quoteFor(input);
  const data = {
    company: need(body.company, "Company name"),
    contactName: need(body.contactName ?? body.name, "Your name", 120),
    email: needEmail(body.email, "Work email"),
    role: need(body.role, "Your role", 120),
    phone: text(body.phone, 40) || null,
    message: text(body.message ?? body.notes, 2000) || null,
    plan: input.plan,
    vessels: input.vessels,
    crewPerVessel: input.crewPerVessel,
    contractMonths: input.contractMonths,
    berths: calculated.berths,
    amount: calculated.annualAmount,
    perBerthMonthly: calculated.perBerthMonthly,
    currency: calculated.currency,
  };
  const createdAt = { gte: new Date(Date.now() - 86400000) };
  const [fromEmail, total] = await Promise.all([
    prisma.proposalRequest.count({ where: { email: data.email, createdAt } }),
    prisma.proposalRequest.count({ where: { createdAt } }),
  ]);
  if (fromEmail >= DAILY_PROPOSALS_PER_EMAIL || total >= DAILY_PROPOSALS_TOTAL) fail(429, "TOO_MANY_REQUESTS", "We already have your request. Please try again tomorrow.");
  const created = await prisma.proposalRequest.create({ data });
  await notifyAdmins(prisma, "INVITATION_RECEIVED", "New proposal request", `${data.company} asked for a ${data.plan.toLowerCase()} plan.`, "PROPOSAL", created.id);
  res.status(201).json({ id: created.id, status: created.status, quote: calculated });
});

export const joinPreview = handled(async (req, res) => {
  const code = need(req.params.code, "Company code", 20).toUpperCase();
  const company = await prisma.company.findUnique({ where: { code } });
  if (!company) return fail(404, "INVALID_CODE", "That company link was not recognised.");
  const status = companyStatus(company);
  const linked = status === "ACTIVE" ? await prisma.user.count({ where: { companyId: company.id } }) : 0;
  res.json({ company: { name: company.name }, open: status === "ACTIVE" && linked < company.berths, status });
});

export const joinCompany = handled(async (req, res) => {
  const code = need(req.body?.code, "Company code", 20).toUpperCase();
  const userId = req.user!.userId;
  const company = await serializable(async (tx) => {
    const match = await tx.company.findUnique({ where: { code }, select: { id: true, adminUserId: true } });
    if (!match) return fail(404, "INVALID_CODE", "That company code was not recognised.");
    const user = await tx.user.findUnique({ where: { id: userId }, select: { companyId: true, role: true, email: true } });
    if (user?.role !== "USER" && user?.role !== "COMPANY_ADMIN") return fail(403, "NOT_A_MEMBER", "Company codes are for member accounts.");
    if (match.adminUserId === userId) return fail(409, "IS_COMPANY_ADMIN", "You are this company's admin.");
    if (user.companyId && user.companyId !== match.id) return fail(409, "ALREADY_LINKED", "You are already linked to another company.");
    const linked = (await linkUsers(tx, match.id, [userId])).company;
    await tx.companyInvite.updateMany({
      where: { companyId: match.id, email: user.email.toLowerCase(), status: { in: ["PENDING", "CANCELLED"] } },
      data: { status: "ACCEPTED", acceptedUserId: userId, acceptedAt: new Date() },
    });
    return linked;
  });
  res.json({ company: { id: company.id, name: company.name, plan: company.plan } });
});

export const leaveCompany = handled(async (req, res) => {
  const userId = req.user!.userId;
  const left = await serializable(async (tx) => {
    const user = await tx.user.findUnique({ where: { id: userId }, select: { companyId: true } });
    if (!user?.companyId) return fail(409, "NOT_LINKED", "You are not part of a company.");
    await tx.user.update({ where: { id: userId }, data: { companyId: null, companyJoinedAt: null } });
    return user.companyId;
  });
  res.json({ left: true, companyId: left });
});

export const myCompany = handled(async (req, res) => {
  const userId = req.user!.userId;
  const [user, administered] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { companyId: true, companyJoinedAt: true } }),
    prisma.company.findFirst({ where: { adminUserId: userId } }),
  ]);
  const company = user?.companyId ? await prisma.company.findUnique({ where: { id: user.companyId }, select: { id: true, name: true, plan: true } }) : null;
  res.json({
    company: company ? { ...company, joinedAt: user!.companyJoinedAt } : null,
    isAdmin: Boolean(administered),
    adminOf: administered ? { id: administered.id, name: administered.name, plan: administered.plan, status: companyStatus(administered), inviteLink: inviteLinkOf(administered.code) } : null,
  });
});
