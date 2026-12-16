import { Response } from "express";
import { PlatformError } from "../../services/platform.service";

export const DAY = 86400000;
export const EMAIL_RE = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

export const fail = (status: number, code: string, message: string, details?: Record<string, unknown>): never => {
  throw new PlatformError(status, code, message, details);
};

export const found = <T>(record: T | null | undefined, label = "Record"): T => {
  if (!record) return fail(404, "NOT_FOUND", `${label} not found.`);
  return record;
};

export function paging(query: any, fallback = 20) {
  const page = Math.max(1, Math.floor(Number(query.page) || 1));
  const limit = Math.min(100, Math.max(1, Math.floor(Number(query.limit) || fallback)));
  return { page, limit, skip: (page - 1) * limit, take: limit };
}

export const pageOf = (rows: unknown[], total: number, current: number, limit: number) => ({
  rows,
  pagination: { page: current, limit, total, totalPages: Math.ceil(total / limit) },
});

export const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");

export const need = (value: unknown, label: string, max = 200) =>
  text(value, max) || fail(422, "MISSING_FIELD", `${label} is required.`);

export const needEmail = (value: unknown, label = "Email") => {
  const email = text(value, 254).toLowerCase();
  if (!EMAIL_RE.test(email)) return fail(422, "INVALID_EMAIL", `${label} must be a valid email address.`);
  return email;
};

export function amountOf(value: unknown, label: string, options: { min?: number; max?: number; optional?: boolean } = {}) {
  if (options.optional && (value === undefined || value === null || value === "")) return null;
  const raw = String(value ?? "").trim();
  const number = Number(raw);
  const min = options.min ?? 0;
  const max = options.max ?? 999999999;
  if (!/^\d+(\.\d{1,2})?$/.test(raw) || number < min || number > max) {
    return fail(422, "INVALID_AMOUNT", `${label} must be a number from ${min} to ${max} with at most 2 decimals.`);
  }
  return number;
}

export const money = (value: unknown, label: string, options: { min?: number; max?: number } = {}) =>
  amountOf(value, label, options) as number;

export function whole(value: unknown, label: string, min = 0, max = 1000000) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) {
    return fail(422, "INVALID_NUMBER", `${label} must be a whole number from ${min} to ${max}.`);
  }
  return number;
}

export function dateOf(value: unknown, label: string, fallback?: Date | null): Date {
  if (value === undefined || value === null || value === "") {
    if (fallback) return fallback;
    return fail(422, "INVALID_DATE", `${label} is required.`);
  }
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) return fail(422, "INVALID_DATE", `${label} must be a valid date.`);
  return date;
}

export function oneOf<T extends string>(value: unknown, allowed: readonly T[], label: string, fallback?: T): T {
  const wanted = String(value ?? "").trim().toUpperCase();
  if (!wanted && fallback) return fallback;
  const match = allowed.find((item) => item === wanted);
  return match ?? fail(422, "INVALID_VALUE", `${label} must be one of ${allowed.join(", ")}.`);
}

export const optionalOf = <T extends string>(value: unknown, allowed: readonly T[]) =>
  allowed.find((item) => item === String(value ?? "").trim().toUpperCase());

export const searchTerm = (query: any) => {
  const q = String(query.q || "").trim().slice(0, 100);
  return q ? { contains: q, mode: "insensitive" as const } : null;
};

const cell = (value: unknown) => {
  if (value === null || value === undefined) return "";
  const raw = value instanceof Date ? value.toISOString() : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) && !/^-?\d+(\.\d+)?$/.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export const EXPORT_LIMIT = 5000;

export function sendCsv(res: Response, name: string, columns: [string, (row: any) => unknown][], rows: any[]) {
  const lines = [columns.map(([title]) => cell(title)).join(",")];
  for (const row of rows) lines.push(columns.map(([, read]) => cell(read(row))).join(","));
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${name}-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.setHeader("Access-Control-Expose-Headers", "Content-Disposition");
  res.send(`﻿${lines.join("\r\n")}`);
}
