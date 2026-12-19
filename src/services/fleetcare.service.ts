import { randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import { fail, DAY } from "../controllers/superadmin/shared";
import { companyStatus, newCompanyCode, PLANS } from "./company.service";
import { prisma, type Tx } from "./platform.service";

export const CONTRACT_MONTHS = [4, 6, 9, 11] as const;
export const INVITE_DAYS = 14;
export const SEAFARERS_PER_BERTH = 1.8;
export const FAMILY_PER_SEAFARER = 2.4;
export const TOKENS_PER_BERTH = 30;
export const LOW_TOKEN_LIMIT = Number(process.env.COMPANY_LOW_TOKEN_LIMIT) || 10;
export const MIN_GROUP = Number(process.env.COMPANY_REPORT_MIN_GROUP) || 10;

type PlanKey = (typeof PLANS)[number];

const DEFAULT_PLANS: Record<PlanKey, { name: string; tagline: string; perBerthMonthly: number; currency: string; highlights: string[]; tableColumn: number; popular: boolean }> = {
  ESSENTIAL: {
    name: "Essential", tagline: "The safety net every crew should have.", perBerthMonthly: 9, currency: "USD", tableColumn: 0, popular: false,
    highlights: ["24/7 crisis and counselling line", "3 counselling sessions per seafarer a year", "Sleep and fatigue programme", "Library and stories for home", "Quarterly anonymous fleet report"],
  },
  PLUS: {
    name: "Plus", tagline: "Support for the seafarer and the family at home.", perBerthMonthly: 16, currency: "USD", tableColumn: 1, popular: true,
    highlights: ["Everything in Essential", "8 counselling sessions a year", "Families at home included", "Fitness programmes for small spaces", "A gift home every contract", "Monthly fleet report"],
  },
  COMPLETE: {
    name: "Complete", tagline: "For fleets that treat wellbeing as part of safety.", perBerthMonthly: 26, currency: "USD", tableColumn: 2, popular: false,
    highlights: ["Everything in Plus", "Counselling without a yearly limit (fair use)", "A sign-off retreat credit each contract", "Wellbeing champion training on every vessel", "Dedicated account manager and benchmarking"],
  },
};

type Cell = boolean | string;
const FEATURES: { label: string; note?: string; values: [Cell, Cell, Cell] }[] = [
  { label: "24/7 crisis and counselling line", note: "In your crew's main languages", values: [true, true, true] },
  { label: "Counselling sessions per seafarer a year", note: "Fair use on Complete", values: ["3", "8", "No yearly limit"] },
  { label: "Wellness credits per seafarer a year", note: "For programmes, experiences and stays", values: ["$120", "$300", "$600"] },
  { label: "Sleep and fatigue programme", values: [true, true, true] },
  { label: "Fitness at sea, for small spaces", values: [false, true, true] },
  { label: "Families at home", note: "Partner, parents, children over 18", values: ["Add-on", true, true] },
  { label: "Children's programmes", note: "Booked by the family", values: [false, true, true] },
  { label: "Library: Vedas, stories, Param Vir Chakra, leaders", values: [true, true, true] },
  { label: "A gift home each contract", values: [false, "$25", "$50"] },
  { label: "Sign-off retreat credit", note: "Each completed contract", values: [false, false, "$150"] },
  { label: "Wellbeing champion training", values: ["1 per fleet", "1 per vessel", "2 per vessel, yearly refresh"] },
  { label: "Anonymous fleet report", note: "No figure from fewer than 10 people", values: ["Quarterly", "Monthly", "Monthly, with benchmarks"] },
  { label: "MLC and SMS evidence pack", note: "Quarterly", values: [true, true, true] },
  { label: "Cadets and trainees", values: ["Free", "Free", "Free"] },
];

const COVER: Record<PlanKey, { credits: number; sessions: number | null }> = {
  ESSENTIAL: { credits: 120, sessions: 3 },
  PLUS: { credits: 300, sessions: 8 },
  COMPLETE: { credits: 600, sessions: null },
};

const round = (value: number) => Math.round(value * 100) / 100;

export async function planList(db: Pick<typeof prisma, "fleetPlan"> = prisma) {
  const rows = await db.fleetPlan.findMany();
  return PLANS.map((plan) => {
    const base = DEFAULT_PLANS[plan];
    const row = rows.find((item) => item.plan === plan);
    return {
      plan, name: base.name, tagline: base.tagline, popular: base.popular, highlights: base.highlights,
      perBerthMonthly: row ? Number(row.perBerthMonthly) : base.perBerthMonthly,
      currency: row?.currency ?? base.currency,
      customised: Boolean(row), updatedAt: row?.updatedAt ?? null,
    };
  });
}

export const featureTable = () => ({ plans: PLANS.map((plan) => ({ plan, name: DEFAULT_PLANS[plan].name })), rows: FEATURES.map((row) => ({ label: row.label, note: row.note ?? null, values: { ESSENTIAL: row.values[0], PLUS: row.values[1], COMPLETE: row.values[2] } })) });

export const benefitsOf = (plan: string) => {
  const key = PLANS.find((item) => item === plan);
  if (!key) return { highlights: [], features: [] };
  const column = DEFAULT_PLANS[key].tableColumn;
  return { highlights: DEFAULT_PLANS[key].highlights, features: FEATURES.map((row) => ({ label: row.label, note: row.note ?? null, value: row.values[column] })) };
};

export async function quoteFor(input: { plan: string; vessels: number; crewPerVessel: number; contractMonths: number }) {
  const prices = await planList();
  const picked = prices.find((item) => item.plan === input.plan);
  if (!picked) return fail(422, "INVALID_VALUE", `Plan must be one of ${PLANS.join(", ")}.`);
  const berths = input.vessels * input.crewPerVessel;
  const annual = round(berths * picked.perBerthMonthly * 12);
  return {
    plan: picked.plan, planName: picked.name, currency: picked.currency, perBerthMonthly: picked.perBerthMonthly,
    vessels: input.vessels, crewPerVessel: input.crewPerVessel, berths,
    contractMonths: input.contractMonths, annualAmount: annual, contractAmount: round(berths * picked.perBerthMonthly * input.contractMonths),
    seafarersCovered: Math.round(berths * SEAFARERS_PER_BERTH), includedTokens: berths * TOKENS_PER_BERTH,
    coverage: {
      berths, seafarersCovered: Math.round(berths * SEAFARERS_PER_BERTH),
      familyMembers: Math.round(berths * SEAFARERS_PER_BERTH * FAMILY_PER_SEAFARER), familyIncluded: input.plan !== "ESSENTIAL",
      wellnessCreditsPerSeafarer: COVER[input.plan as PlanKey].credits, wellnessCreditsCurrency: "USD",
      counsellingSessionsPerSeafarer: COVER[input.plan as PlanKey].sessions, cadetsAndTrainees: "Free",
    },
  };
}

export const frontendOrigin = () => (process.env.FRONTEND_URL || "https://anandam-frontend-nine.vercel.app").replace(/\/$/, "");
export const inviteLinkOf = (code: string) => `${frontendOrigin()}/join/${encodeURIComponent(code)}`;
export const activationLinkOf = (token: string) => `${frontendOrigin()}/company/activate?token=${encodeURIComponent(token)}`;

export type CompanyRow = Prisma.CompanyGetPayload<{}>;

export async function syncAdminRoles(tx: Tx, ids: (string | null | undefined)[]) {
  for (const id of new Set(ids.filter((item): item is string => Boolean(item)))) {
    const user = await tx.user.findUnique({ where: { id }, select: { role: true } });
    if (!user) continue;
    const manages = (await tx.company.count({ where: { adminUserId: id } })) > 0;
    if (manages && user.role === "USER") await tx.user.update({ where: { id }, data: { role: "COMPANY_ADMIN" } });
    if (!manages && user.role === "COMPANY_ADMIN") await tx.user.update({ where: { id }, data: { role: "USER" } });
  }
}

export async function assignAdmin(tx: Tx, company: CompanyRow) {
  const previous = company.adminUserId;
  const email = (company.adminEmail || "").trim().toLowerCase();
  if (!email) {
    await tx.company.update({ where: { id: company.id }, data: { adminUserId: null, adminActivationToken: null } });
    await syncAdminRoles(tx, [previous]);
    return { linked: false, token: null as string | null, email: null as string | null };
  }
  const user = await tx.user.findFirst({ where: { email: { equals: email, mode: "insensitive" }, role: { in: ["USER", "COMPANY_ADMIN"] }, status: { not: "REMOVED" } }, select: { id: true, companyId: true } });
  if (user && !user.companyId) {
    await tx.company.update({ where: { id: company.id }, data: { adminUserId: user.id, adminActivationToken: null } });
    await syncAdminRoles(tx, [previous, user.id]);
    return { linked: true, token: null, email };
  }
  const token = randomBytes(24).toString("hex");
  await tx.company.update({ where: { id: company.id }, data: { adminUserId: null, adminActivationToken: token } });
  await syncAdminRoles(tx, [previous]);
  return { linked: false, token, email };
}

export async function adminCompany(userId: string, requestedCompanyId?: unknown) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
  if (user?.role === "SUPER_ADMIN" && typeof requestedCompanyId === "string" && requestedCompanyId) {
    const company = await prisma.company.findUnique({ where: { id: requestedCompanyId } });
    return company ?? fail(404, "NOT_FOUND", "Company not found.");
  }
  const company = await prisma.company.findFirst({ where: { adminUserId: userId } });
  return company ?? fail(403, "NOT_COMPANY_ADMIN", "This account is not a company admin.");
}

export async function activeAdminCompany(userId: string, requestedCompanyId?: unknown) {
  const company = await adminCompany(userId, requestedCompanyId);
  const status = companyStatus(company);
  if (status !== "ACTIVE") return fail(409, "COMPANY_NOT_ACTIVE", `This company plan is ${status.toLowerCase()}.`, { status });
  return company;
}

export async function activateAccount(tx: Tx, input: { proposal: Prisma.ProposalRequestGetPayload<{}>; actorId: string; startDate?: Date; includedTokens?: number; reference?: string }) {
  const { proposal } = input;
  if (await tx.company.findUnique({ where: { email: proposal.email }, select: { id: true } })) {
    return fail(409, "COMPANY_EXISTS", "A company with this work email already exists. Open that company instead of accepting a second proposal.");
  }
  const startDate = input.startDate ?? new Date();
  const expiry = new Date(startDate);
  expiry.setUTCFullYear(expiry.getUTCFullYear() + 1);
  const expiryDate = new Date(expiry.getTime() - DAY);
  const amount = proposal.amount ?? new Prisma.Decimal(0);
  const tokens = input.includedTokens ?? proposal.berths * TOKENS_PER_BERTH;
  const company = await tx.company.create({
    data: {
      name: proposal.company, email: proposal.email, adminName: proposal.contactName, adminDesignation: proposal.role, adminEmail: proposal.email, adminPhone: proposal.phone,
      phone: proposal.phone, plan: proposal.plan, perBerthMonthly: proposal.perBerthMonthly, subscriptionAmount: amount, currency: proposal.currency, billingCycle: "ANNUAL",
      vessels: proposal.vessels, berths: proposal.berths, includedTokens: tokens, tokenBalance: tokens, lastTokensAt: new Date(), startDate, expiryDate,
      renewalDate: new Date(expiryDate.getTime() + DAY), paymentStatus: "PAID", code: await newCompanyCode(tx, proposal.company), proposalId: proposal.id,
    },
  });
  await tx.companyTerm.create({ data: { companyId: company.id, label: `${company.plan} plan`, plan: company.plan, amount, currency: company.currency, startDate, status: "PAID" } });
  await tx.paymentReceipt.create({
    data: {
      category: "FLEET_PLAN", reference: input.reference || `term ${startDate.toISOString().slice(0, 10)}`, payerName: company.name, amount, currency: company.currency,
      companyId: company.id, receivedOn: new Date(), createdById: input.actorId,
    },
  });
  const admin = await assignAdmin(tx, company);
  return { company, admin };
}
