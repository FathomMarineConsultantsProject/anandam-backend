import { Prisma } from "@prisma/client";
import { clean, nextOccurrence } from "../services/community.service";
import { prisma } from "../services/platform.service";
import { handled } from "../utils/handled";
import { fail, found } from "./superadmin/shared";

function celebrationInput(body: any, partial: boolean) {
  const data: Prisma.CommunityCelebrationUncheckedUpdateInput = {};
  if (!partial || body.title !== undefined) {
    const title = clean(body.title, 100);
    if (!title) fail(422, "TITLE_REQUIRED", "Enter the celebration title.");
    data.title = title;
  }
  if (body.kind !== undefined) data.kind = clean(body.kind, 30).toUpperCase() || "HOLIDAY";
  if (body.accent !== undefined) data.accent = clean(body.accent, 30).toUpperCase() || null;
  if (body.active !== undefined) data.active = body.active === true || body.active === "true";
  if (!partial || body.month !== undefined || body.day !== undefined || body.year !== undefined) {
    const month = Number(body.month);
    const day = Number(body.day);
    const year = body.year === undefined || body.year === null || body.year === "" ? null : Number(body.year);
    const valid = Number.isInteger(month) && Number.isInteger(day) && month >= 1 && month <= 12 && day >= 1 && day <= 31;
    if (!valid) fail(422, "INVALID_DATE", "Provide a valid month and day.");
    if (year !== null && (!Number.isInteger(year) || year < 2000 || year > 2200)) fail(422, "INVALID_DATE", "Provide a valid year or leave it empty to repeat every year.");
    const probe = new Date(Date.UTC(year ?? 2024, month - 1, day));
    if (probe.getUTCMonth() !== month - 1) fail(422, "INVALID_DATE", "That date does not exist.");
    data.month = month;
    data.day = day;
    data.year = year;
  }
  return data;
}

export const adminListCelebrations = handled(async (_req, res) => {
  const rows = await prisma.communityCelebration.findMany({ orderBy: [{ month: "asc" }, { day: "asc" }], include: { _count: { select: { wishes: true } } } });
  res.json({
    celebrations: rows.map(row => ({
      id: row.id, title: row.title, kind: row.kind, accent: row.accent, active: row.active, month: row.month, day: row.day, year: row.year,
      nextDate: nextOccurrence(row.month, row.day, row.year)?.toISOString().slice(0, 10) ?? null, wishesCount: row._count.wishes,
    })),
  });
});

export const adminCreateCelebration = handled(async (req, res) => {
  const data = celebrationInput(req.body || {}, false) as Prisma.CommunityCelebrationUncheckedCreateInput;
  const row = await prisma.communityCelebration.create({ data });
  res.status(201).json({ celebration: row });
});

export const adminUpdateCelebration = handled(async (req, res) => {
  const row = found(await prisma.communityCelebration.findUnique({ where: { id: String(req.params.id) } }), "Celebration");
  const data = celebrationInput(req.body || {}, true);
  if (!Object.keys(data).length) fail(422, "NOTHING_TO_SAVE", "Nothing to save.");
  res.json({ celebration: await prisma.communityCelebration.update({ where: { id: row.id }, data }) });
});

export const adminDeleteCelebration = handled(async (req, res) => {
  const row = found(await prisma.communityCelebration.findUnique({ where: { id: String(req.params.id) } }), "Celebration");
  await prisma.communityCelebration.delete({ where: { id: row.id } });
  res.json({ message: "Celebration deleted." });
});
