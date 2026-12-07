import { createHash, createHmac, randomInt, timingSafeEqual } from "crypto";
import { Request } from "express";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

export const OTP_MINUTES = 10;
export const OTP_RESEND_SECONDS = 60;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_MAX_RESENDS = 3;

export type OtpPurpose = "LOGIN" | "SIGNUP";

export const loginOtpEnabled = () => String(process.env.LOGIN_OTP_ENABLED ?? "false").toLowerCase() !== "false";

const secret = () => process.env.AUTH_OTP_SECRET || process.env.JWT_REFRESH_SECRET || "anandum-otp";

export function clientAddress(req: Request) {
  const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return forwarded || req.ip || req.socket?.remoteAddress || "unknown";
}

export const fingerprint = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 32);

export const newCode = () => randomInt(0, 1000000).toString().padStart(6, "0");

const codeHash = (id: string, code: string) => createHmac("sha256", secret()).update(`${id}:${code}`).digest("hex");

const sameHash = (a: string, b: string) => {
  const left = Buffer.from(a, "hex");
  const right = Buffer.from(b, "hex");
  return left.length === right.length && timingSafeEqual(left, right);
};

export async function throttleRecord(key: string, windowMs: number) {
  const rows = await prisma.$queryRaw<{ count: number }[]>`
    INSERT INTO "AuthThrottle" ("key", "count", "resetAt")
    VALUES (${key}, 1, NOW() + (${windowMs / 1000}::double precision * INTERVAL '1 second'))
    ON CONFLICT ("key") DO UPDATE SET
      "count" = CASE WHEN "AuthThrottle"."resetAt" <= NOW() THEN 1 ELSE "AuthThrottle"."count" + 1 END,
      "resetAt" = CASE WHEN "AuthThrottle"."resetAt" <= NOW() THEN NOW() + (${windowMs / 1000}::double precision * INTERVAL '1 second') ELSE "AuthThrottle"."resetAt" END
    RETURNING "count"
  `;
  return Number(rows[0]?.count ?? 1);
}

export async function throttleBlocked(key: string, limit: number) {
  const row = await prisma.authThrottle.findUnique({ where: { key } });
  if (!row || row.resetAt.getTime() <= Date.now() || row.count < limit) return 0;
  return Math.max(1, Math.ceil((row.resetAt.getTime() - Date.now()) / 1000));
}

export const throttleClear = (key: string) => prisma.authThrottle.deleteMany({ where: { key } });

export async function createChallenge(input: { purpose: OtpPurpose; email: string; userId?: string | null; payload?: unknown; deliverable?: boolean }) {
  await prisma.authOtp.deleteMany({ where: { expiresAt: { lt: new Date(Date.now() - 24 * 3600000) } } });
  const row = await prisma.authOtp.create({
    data: {
      purpose: input.purpose,
      email: input.email,
      userId: input.userId ?? null,
      codeHash: "pending",
      payload: input.payload ? JSON.stringify(input.payload) : null,
      expiresAt: new Date(Date.now() + OTP_MINUTES * 60000),
      resendAvailableAt: new Date(Date.now() + OTP_RESEND_SECONDS * 1000),
    },
  });
  const code = input.deliverable === false ? newCode() + newCode() : newCode();
  await prisma.authOtp.update({ where: { id: row.id }, data: { codeHash: codeHash(row.id, code) } });
  return { id: row.id, code };
}

export async function replaceCode(id: string) {
  const code = newCode();
  await prisma.authOtp.update({
    where: { id },
    data: {
      codeHash: codeHash(id, code),
      attempts: 0,
      resendCount: { increment: 1 },
      expiresAt: new Date(Date.now() + OTP_MINUTES * 60000),
      resendAvailableAt: new Date(Date.now() + OTP_RESEND_SECONDS * 1000),
    },
  });
  return code;
}

export type CheckResult = {
  ok: boolean;
  row?: NonNullable<Awaited<ReturnType<typeof prisma.authOtp.findUnique>>>;
  status?: number;
  code?: string;
  message?: string;
  attemptsRemaining?: number;
};

const INVALID = { ok: false, status: 400, code: "INVALID_CODE", message: "That code isn't right. Check it and try again." } as CheckResult;
const EXPIRED = { ok: false, status: 400, code: "CODE_EXPIRED", message: "This code has expired or was already used. Request a new one." } as CheckResult;
const LOCKED = { ok: false, status: 429, code: "TOO_MANY_ATTEMPTS", message: "Too many incorrect attempts. Please start again." } as CheckResult;

export async function checkCode(id: unknown, purpose: OtpPurpose, code: unknown): Promise<CheckResult> {
  const challengeId = String(id || "");
  const submitted = String(code || "").trim();
  if (!challengeId || !/^\d{6}$/.test(submitted)) return INVALID;
  const row = await prisma.authOtp.findUnique({ where: { id: challengeId } });
  if (!row || row.purpose !== purpose) return INVALID;
  if (row.consumedAt || row.expiresAt.getTime() <= Date.now()) return EXPIRED;
  if (row.attempts >= OTP_MAX_ATTEMPTS) return LOCKED;

  const counted = await prisma.authOtp.updateMany({
    where: { id: row.id, consumedAt: null, attempts: { lt: OTP_MAX_ATTEMPTS } },
    data: { attempts: { increment: 1 } },
  });
  if (counted.count !== 1) return LOCKED;

  if (!sameHash(codeHash(row.id, submitted), row.codeHash)) {
    const remaining = OTP_MAX_ATTEMPTS - (row.attempts + 1);
    if (remaining <= 0) return LOCKED;
    return { ...INVALID, attemptsRemaining: remaining };
  }

  const used = await prisma.authOtp.updateMany({ where: { id: row.id, consumedAt: null }, data: { consumedAt: new Date() } });
  if (used.count !== 1) return EXPIRED;
  return { ok: true, row };
}

export const findOpenChallenge = (id: unknown) =>
  prisma.authOtp.findUnique({ where: { id: String(id || "") } });
