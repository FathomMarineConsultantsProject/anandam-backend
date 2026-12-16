import { linkUsers, PLANS } from "../services/company.service";
import { prisma, serializable } from "../services/platform.service";
import { notifyAdmins } from "../services/records";
import { handled } from "../utils/handled";
import { amountOf, fail, need, needEmail, oneOf, text, whole } from "./superadmin/shared";

const DAILY_PROPOSALS_PER_EMAIL = 3;
const DAILY_PROPOSALS_TOTAL = 200;

export const createProposal = handled(async (req, res) => {
  const body = req.body || {};
  const data = {
    company: need(body.company, "Company name"),
    contactName: need(body.contactName, "Contact person", 120),
    email: needEmail(body.email),
    phone: text(body.phone, 40) || null,
    plan: oneOf(body.plan, PLANS, "Plan"),
    vessels: whole(body.vessels, "Vessels", 1, 100000),
    berths: whole(body.berths, "Berths", 1, 1000000),
    amount: amountOf(body.amount, "Subscription amount", { optional: true }),
    perBerthMonthly: amountOf(body.perBerthMonthly, "Per berth price", { optional: true }),
    currency: (text(body.currency, 3) || "INR").toUpperCase(),
  };
  const createdAt = { gte: new Date(Date.now() - 86400000) };
  const [fromEmail, total] = await Promise.all([
    prisma.proposalRequest.count({ where: { email: data.email, createdAt } }),
    prisma.proposalRequest.count({ where: { createdAt } }),
  ]);
  if (fromEmail >= DAILY_PROPOSALS_PER_EMAIL || total >= DAILY_PROPOSALS_TOTAL) fail(429, "TOO_MANY_REQUESTS", "We already have your request. Please try again tomorrow.");
  const created = await prisma.proposalRequest.create({ data });
  await notifyAdmins(prisma, "INVITATION_RECEIVED", "New proposal request", `${data.company} asked for a ${data.plan.toLowerCase()} plan.`, "PROPOSAL", created.id);
  res.status(201).json({ id: created.id, status: created.status });
});

export const joinCompany = handled(async (req, res) => {
  const code = need(req.body?.code, "Company code", 20).toUpperCase();
  const userId = req.user!.userId;
  const company = await serializable(async (tx) => {
    const match = await tx.company.findUnique({ where: { code }, select: { id: true } });
    if (!match) return fail(404, "INVALID_CODE", "That company code was not recognised.");
    const user = await tx.user.findUnique({ where: { id: userId }, select: { companyId: true, role: true } });
    if (user?.role !== "USER") return fail(403, "NOT_A_MEMBER", "Company codes are for member accounts.");
    if (user.companyId && user.companyId !== match.id) return fail(409, "ALREADY_LINKED", "You are already linked to another company.");
    return (await linkUsers(tx, match.id, [userId])).company;
  });
  res.json({ company: { id: company.id, name: company.name, plan: company.plan } });
});

export const myCompany = handled(async (req, res) => {
  const user = await prisma.user.findUnique({ where: { id: req.user!.userId }, select: { companyId: true, companyJoinedAt: true } });
  const company = user?.companyId ? await prisma.company.findUnique({ where: { id: user.companyId }, select: { id: true, name: true, plan: true } }) : null;
  res.json({ company: company ? { ...company, joinedAt: user!.companyJoinedAt } : null });
});
