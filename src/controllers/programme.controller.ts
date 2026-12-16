import { Prisma } from "@prisma/client";
import { prisma, serializable } from "../services/platform.service";
import { publicPractitionerWhere } from "../services/practitionerVisibility";
import { handled } from "../utils/handled";
import { amountOf, dateOf, fail, found, need, oneOf, pageOf, paging, text, whole } from "./superadmin/shared";
import { enrolmentCounts, SOURCES } from "./superadmin/catalog";

const TYPES = ["PROGRAMME", "EVENT", "WORKSHOP"] as const;
const FORMATS = ["ONLINE", "IN_PERSON", "HYBRID"] as const;
const STATUSES = ["DRAFT", "PUBLISHED", "COMPLETED"] as const;

async function ownProfile(userId: string) {
  const profile = await prisma.practitionerProfile.findUnique({ where: { userId }, select: { id: true, approvalStatus: true, user: { select: { role: true } } } });
  if (!profile || profile.user.role !== "PRACTITIONER") return fail(403, "NOT_A_PRACTITIONER", "Only practitioners can manage programmes.");
  return profile;
}

function programmeFields(body: any, current?: Prisma.ProgrammeGetPayload<{}>) {
  const data: Record<string, unknown> = {};
  const has = (key: string) => body?.[key] !== undefined;
  if (!current || has("name")) data.name = need(body?.name, "Programme name");
  const strings: [string, number][] = [["category", 80], ["description", 5000], ["coverImageUrl", 600], ["audience", 200], ["venue", 200], ["address", 400], ["startTime", 10], ["timeZone", 60], ["frequency", 60]];
  for (const [key, max] of strings) if (has(key)) data[key] = text(body[key], max) || null;
  if (has("coverImageUrl") && data.coverImageUrl && !/^https:\/\//i.test(String(data.coverImageUrl))) fail(422, "INVALID_URL", "Cover image must be an https link.");
  if (has("type")) data.type = oneOf(body.type, TYPES, "Type");
  if (has("format")) data.format = oneOf(body.format, FORMATS, "Format");
  if (has("status")) data.status = oneOf(body.status, STATUSES, "Status");
  if (has("startDate")) data.startDate = body.startDate ? dateOf(body.startDate, "Start date") : null;
  if (has("endDate")) data.endDate = body.endDate ? dateOf(body.endDate, "End date") : null;
  for (const [key, label] of [["durationMinutes", "Duration"], ["sessions", "Number of sessions"], ["capacity", "Capacity"]] as const) {
    if (has(key)) data[key] = body[key] === null || body[key] === "" ? null : whole(body[key], label, 1, 100000);
  }
  if (has("price")) data.price = amountOf(body.price, "Price", { optional: true }) ?? 0;
  if (has("currency")) data.currency = need(body.currency, "Currency", 3).toUpperCase();

  const merged = { ...current, ...data } as { status?: string; startDate?: Date | null; endDate?: Date | null; capacity?: number | null };
  if (merged.endDate && merged.startDate && merged.endDate < merged.startDate) fail(422, "INVALID_DATE", "End date must be after the start date.");
  if (merged.status === "PUBLISHED" && (!merged.startDate || !merged.capacity)) fail(422, "INCOMPLETE", "Add a start date and capacity before publishing.");
  return data;
}

export const listMyProgrammes = handled(async (req, res) => {
  const profile = await ownProfile(req.user!.userId);
  const rows = await prisma.programme.findMany({ where: { practitionerId: profile.id }, orderBy: { createdAt: "desc" }, take: 200 });
  const counts = await enrolmentCounts("PRACTITIONER", rows.map((row) => row.id));
  res.json({ rows: rows.map((row) => ({ ...row, enrolled: counts.get(row.id) || 0 })) });
});

export const createProgramme = handled(async (req, res) => {
  const profile = await ownProfile(req.user!.userId);
  if (profile.approvalStatus !== "APPROVED") fail(403, "PRACTITIONER_NOT_APPROVED", "Your profile must be approved first.");
  const data = programmeFields(req.body) as Prisma.ProgrammeUncheckedCreateInput;
  res.status(201).json({ record: await prisma.programme.create({ data: { ...data, practitionerId: profile.id } }) });
});

export const updateProgramme = handled(async (req, res) => {
  const profile = await ownProfile(req.user!.userId);
  const current = found(await prisma.programme.findFirst({ where: { id: String(req.params.id), practitionerId: profile.id } }), "Programme");
  const data = programmeFields(req.body, current);
  if (data.status === "PUBLISHED" && profile.approvalStatus !== "APPROVED") fail(403, "PRACTITIONER_NOT_APPROVED", "Your profile must be approved first.");
  res.json({ record: await prisma.programme.update({ where: { id: current.id }, data }) });
});

async function listedPractitioners() {
  const rows = await prisma.practitionerProfile.findMany({ where: publicPractitionerWhere, select: { id: true, user: { select: { fullName: true } } } });
  return new Map(rows.map((row) => [row.id, row.user.fullName]));
}

export const listPublishedProgrammes = handled(async (req, res) => {
  const { page, limit, skip, take } = paging(req.query);
  const practitioners = await listedPractitioners();
  const where: Prisma.ProgrammeWhereInput = { status: "PUBLISHED", practitionerId: { in: [...practitioners.keys()] }, OR: [{ endDate: null }, { endDate: { gte: new Date() } }] };
  const [rows, total] = await Promise.all([
    prisma.programme.findMany({ where, skip, take, orderBy: { startDate: "asc" } }),
    prisma.programme.count({ where }),
  ]);
  const counts = await enrolmentCounts("PRACTITIONER", rows.map((row) => row.id));
  res.json(pageOf(rows.map((row) => ({ ...row, createdBy: practitioners.get(row.practitionerId), enrolled: counts.get(row.id) || 0 })), total, page, limit));
});

export const enrol = handled(async (req, res) => {
  const targetId = String(req.params.id);
  const source = oneOf(req.body?.source, SOURCES, "Source", "PRACTITIONER");
  const userId = req.user!.userId;
  const listed = source === "PRACTITIONER" ? [...(await listedPractitioners()).keys()] : [];

  const record = await serializable(async (tx) => {
    let capacity: number | null;
    let price: number;
    if (source === "PRACTITIONER") {
      const programme = found(await tx.programme.findFirst({ where: { id: targetId, status: "PUBLISHED", practitionerId: { in: listed } } }), "Programme");
      if (programme.endDate && programme.endDate.getTime() < Date.now()) fail(409, "PROGRAMME_ENDED", "This programme has ended.");
      capacity = programme.capacity;
      price = Number(programme.price);
    } else {
      const event = found(await tx.resortEvent.findFirst({
        where: { id: targetId, status: "PUBLISHED", property: { status: "PUBLISHED", owner: { user: { status: "ACTIVE" } } }, occurrences: { some: { endAt: { gte: new Date() } } } },
      }), "Programme");
      capacity = event.maxParticipants;
      price = Number(event.price || 0);
    }
    const existing = await tx.programmeEnrolment.findUnique({ where: { source_targetId_userId: { source, targetId, userId } } });
    if (existing && existing.status !== "CANCELLED") return existing;
    const taken = await tx.programmeEnrolment.count({ where: { source, targetId, status: { not: "CANCELLED" } } });
    if (capacity !== null && taken >= capacity) fail(409, "PROGRAMME_FULL", "There are no seats left.");
    const status = price > 0 ? "REQUESTED" : "CONFIRMED";
    return tx.programmeEnrolment.upsert({
      where: { source_targetId_userId: { source, targetId, userId } },
      update: { status, createdAt: new Date() },
      create: { source, targetId, userId, status },
    });
  });
  res.status(201).json({ record });
});

export const cancelEnrolment = handled(async (req, res) => {
  const changed = await prisma.programmeEnrolment.updateMany({
    where: { targetId: String(req.params.id), userId: req.user!.userId, status: { in: ["REQUESTED", "CONFIRMED"] } },
    data: { status: "CANCELLED" },
  });
  if (!changed.count) fail(404, "NOT_FOUND", "Enrolment not found.");
  res.json({ cancelled: true });
});
