import { randomInt } from "node:crypto";
import { fail } from "../controllers/superadmin/shared";
import type { Tx } from "./platform.service";

const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export const PLANS = ["ESSENTIAL", "PLUS", "COMPLETE"] as const;

export const expiryCutoff = () => new Date(Date.now() - 86400000);

export const companyStatus = (company: { suspendedAt: Date | null; expiryDate: Date }) =>
  company.suspendedAt ? "SUSPENDED" : company.expiryDate.getTime() < expiryCutoff().getTime() ? "EXPIRED" : "ACTIVE";

export async function newCompanyCode(tx: Tx, name: string) {
  const prefix = (name.replace(/[^a-z]/gi, "").toUpperCase() + "ANM").slice(0, 3);
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const code = `${prefix}-${Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("")}`;
    if (!(await tx.company.findUnique({ where: { code }, select: { id: true } }))) return code;
  }
  return fail(503, "CODE_UNAVAILABLE", "Could not create a company code. Please try again.");
}

export async function linkUsers(tx: Tx, companyId: string, userIds: string[]) {
  const company = await tx.company.findUnique({ where: { id: companyId } });
  if (!company) return fail(404, "NOT_FOUND", "Company not found.");
  const status = companyStatus(company);
  if (status !== "ACTIVE") return fail(409, "COMPANY_NOT_ACTIVE", `This company is ${status.toLowerCase()}.`);

  const users = await tx.user.findMany({
    where: { id: { in: userIds }, status: { not: "REMOVED" }, role: { not: "SUPER_ADMIN" } },
    select: { id: true, companyId: true },
  });
  if (users.length !== userIds.length) return fail(404, "USER_NOT_FOUND", "One or more users could not be found.");

  const joining = users.filter((user) => user.companyId !== companyId).map((user) => user.id);
  const linked = await tx.user.count({ where: { companyId } });
  if (linked + joining.length > company.berths) {
    return fail(409, "COVERAGE_FULL", "This company does not have enough berths left.", { coverageLeft: Math.max(0, company.berths - linked) });
  }
  await tx.user.updateMany({ where: { id: { in: joining } }, data: { companyId, companyJoinedAt: new Date() } });
  return { company, linked: joining.length };
}
