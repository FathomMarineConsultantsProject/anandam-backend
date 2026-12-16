import { NextFunction, Response } from "express";
import { Prisma } from "@prisma/client";
import type { AuthRequest } from "../../middleware/auth.middleware";
import { sweepQuietly } from "../../services/booking.service";
import { prisma } from "../../services/platform.service";
import { handled } from "../../utils/handled";
import { EXPORT_LIMIT, found, oneOf, pageOf, paging } from "./shared";

const TYPES = ["ALL", "CONSULTATION", "PROGRAMME", "RESORT"] as const;
const STATUSES = ["AWAITING_CONFIRMATION", "CONFIRMED", "COMPLETED", "CANCELLED"] as const;

type BookingRow = {
  id: string; type: "CONSULTATION" | "PROGRAMME" | "RESORT"; createdAt: Date; member: string; provider: string;
  status: (typeof STATUSES)[number]; session: Date | null; title: string | null;
};

const enquirySelect = {
  id: true, status: true, createdAt: true, requestedStart: true, supportTopic: true, serviceName: true,
  user: { select: { fullName: true } },
  practitioner: { select: { user: { select: { fullName: true } } } },
  appointment: { select: { status: true, scheduledStart: true } },
} satisfies Prisma.MarketplaceEnquirySelect;

export function consultationStatus(row: { status: string; appointment: { status: string } | null }): (typeof STATUSES)[number] {
  if (row.appointment?.status === "COMPLETED") return "COMPLETED";
  if (row.appointment?.status === "CANCELLED" || row.appointment?.status === "NO_SHOW" || row.status === "DECLINED" || row.status === "CLOSED") return "CANCELLED";
  return row.status === "CONFIRMED" ? "CONFIRMED" : "AWAITING_CONFIRMATION";
}

const consultationWhere: Record<(typeof STATUSES)[number], Prisma.MarketplaceEnquiryWhereInput> = {
  COMPLETED: { appointment: { is: { status: "COMPLETED" } } },
  CONFIRMED: { status: "CONFIRMED", OR: [{ appointment: { is: null } }, { appointment: { is: { status: "CONFIRMED" } } }] },
  CANCELLED: { OR: [{ status: { in: ["DECLINED", "CLOSED"] }, NOT: { appointment: { is: { status: "COMPLETED" } } } }, { appointment: { is: { status: { in: ["CANCELLED", "NO_SHOW"] } } } }] },
  AWAITING_CONFIRMATION: { status: { in: ["PENDING", "TIME_PROPOSED", "RESCHEDULE_REQUESTED"] } },
};

const reservationStatus = (status: string): (typeof STATUSES)[number] =>
  status === "DEPARTED" ? "COMPLETED" : status === "CANCELLED" || status === "NO_SHOW" ? "CANCELLED" : "CONFIRMED";

const enrolmentStatus = (status: string): (typeof STATUSES)[number] =>
  status === "REQUESTED" ? "AWAITING_CONFIRMATION" : status === "COMPLETED" || status === "CANCELLED" ? status : "CONFIRMED";

async function consultations(q: string, status?: (typeof STATUSES)[number]): Promise<BookingRow[]> {
  const contains = { contains: q, mode: "insensitive" as const };
  const rows = await prisma.marketplaceEnquiry.findMany({
    where: {
      AND: [
        q ? { OR: [{ user: { fullName: contains } }, { practitioner: { user: { fullName: contains } } }, { supportTopic: contains }] } : {},
        status ? consultationWhere[status] : {},
      ],
    },
    orderBy: { createdAt: "desc" }, take: EXPORT_LIMIT, select: enquirySelect,
  });
  return rows.map((row) => ({
    id: row.id, type: "CONSULTATION", createdAt: row.createdAt, member: row.user.fullName, provider: row.practitioner.user.fullName,
    status: consultationStatus(row), session: row.appointment?.scheduledStart ?? row.requestedStart, title: row.serviceName || row.supportTopic,
  }));
}

async function resortBookings(): Promise<BookingRow[]> {
  const rows = await prisma.resortReservation.findMany({
    orderBy: { createdAt: "desc" }, take: EXPORT_LIMIT,
    select: { id: true, createdAt: true, guestName: true, status: true, checkInDate: true, property: { select: { name: true } }, roomType: { select: { name: true } } },
  });
  return rows.map((row) => ({
    id: row.id, type: "RESORT", createdAt: row.createdAt, member: row.guestName, provider: row.property.name || "Unnamed resort",
    status: reservationStatus(row.status), session: row.checkInDate, title: row.roomType.name,
  }));
}

async function programmeBookings(): Promise<BookingRow[]> {
  const rows = await prisma.programmeEnrolment.findMany({ orderBy: { createdAt: "desc" }, take: EXPORT_LIMIT });
  const ids = (source: string) => rows.filter((row) => row.source === source).map((row) => row.targetId);
  const [users, programmes, events] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: rows.map((row) => row.userId) } }, select: { id: true, fullName: true } }),
    prisma.programme.findMany({ where: { id: { in: ids("PRACTITIONER") } }, select: { id: true, name: true, startDate: true, practitionerId: true } }),
    prisma.resortEvent.findMany({ where: { id: { in: ids("RESORT") } }, select: { id: true, name: true, property: { select: { name: true } }, occurrences: { orderBy: { startAt: "asc" }, take: 1, select: { startAt: true } } } }),
  ]);
  const profiles = await prisma.practitionerProfile.findMany({ where: { id: { in: programmes.map((item) => item.practitionerId) } }, select: { id: true, user: { select: { fullName: true } } } });
  const userName = new Map(users.map((item) => [item.id, item.fullName]));
  const profileName = new Map(profiles.map((item) => [item.id, item.user.fullName]));
  const targets = new Map<string, { title: string; provider: string; session: Date | null }>([
    ...programmes.map((item) => [item.id, { title: item.name, provider: profileName.get(item.practitionerId) || "Removed practitioner", session: item.startDate }] as const),
    ...events.map((item) => [item.id, { title: item.name || "Untitled", provider: item.property.name || "Unnamed resort", session: item.occurrences[0]?.startAt ?? null }] as const),
  ]);
  return rows.map((row) => ({
    id: row.id, type: "PROGRAMME", createdAt: row.createdAt, member: userName.get(row.userId) || "Removed user", provider: targets.get(row.targetId)?.provider || "Unknown",
    status: enrolmentStatus(row.status), session: targets.get(row.targetId)?.session ?? null, title: targets.get(row.targetId)?.title ?? null,
  }));
}

async function bookingStats() {
  const now = new Date();
  const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const counts = await Promise.all([
    prisma.marketplaceEnquiry.count(), prisma.resortReservation.count(), prisma.programmeEnrolment.count(),
    prisma.marketplaceEnquiry.count({ where: { createdAt: { gte: month } } }), prisma.resortReservation.count({ where: { createdAt: { gte: month } } }), prisma.programmeEnrolment.count({ where: { createdAt: { gte: month } } }),
    prisma.appointment.count({ where: { status: "COMPLETED" } }), prisma.resortReservation.count({ where: { status: "DEPARTED" } }), prisma.programmeEnrolment.count({ where: { status: "COMPLETED" } }),
  ]);
  return { total: counts[0] + counts[1] + counts[2], thisMonth: counts[3] + counts[4] + counts[5], completed: counts[6] + counts[7] + counts[8] };
}

const unified = handled(async (req, res) => {
  await sweepQuietly();
  const type = oneOf(req.query.type, TYPES, "Type", "ALL");
  const status = STATUSES.find((item) => item === String(req.query.status || "").toUpperCase());
  const q = String(req.query.q || "").trim().slice(0, 100);
  const { page, limit, skip, take } = paging(req.query);
  const wanted = (item: (typeof TYPES)[number]) => type === "ALL" || type === item;
  const lists = await Promise.all([
    wanted("CONSULTATION") ? consultations(q, status) : [],
    wanted("RESORT") ? resortBookings() : [],
    wanted("PROGRAMME") ? programmeBookings() : [],
  ]);
  const needle = q.toLowerCase();
  const rows = lists.flat()
    .filter((row) => !status || row.status === status)
    .filter((row) => !needle || row.type === "CONSULTATION" || [row.member, row.provider, row.title, row.type].some((value) => value?.toLowerCase().includes(needle)))
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  res.json({ ...pageOf(rows.slice(skip, skip + take), rows.length, page, limit), stats: await bookingStats() });
});

export function bookingList(req: AuthRequest, res: Response, next: NextFunction) {
  if (req.query.type === undefined) return next();
  return unified(req, res);
}

const otherDetail = handled(async (req, res) => {
  const id = String(req.params.id);
  const type = oneOf(req.query.type, ["PROGRAMME", "RESORT"] as const, "Type");
  if (type === "RESORT") {
    const reservation = found(await prisma.resortReservation.findUnique({
      where: { id },
      include: { property: { select: { id: true, name: true, enquiryEmail: true, phoneNumber: true, city: true, country: true } }, roomType: { select: { id: true, name: true } } },
    }), "Booking");
    res.json({ record: { ...reservation, type, status: reservationStatus(reservation.status), reservationStatus: reservation.status } });
    return;
  }
  const enrolment = found(await prisma.programmeEnrolment.findUnique({ where: { id } }), "Booking");
  const [member, target] = await Promise.all([
    prisma.user.findUnique({ where: { id: enrolment.userId }, select: { id: true, fullName: true, email: true } }),
    enrolment.source === "RESORT"
      ? prisma.resortEvent.findUnique({ where: { id: enrolment.targetId }, select: { id: true, name: true, price: true, currency: true, property: { select: { id: true, name: true, enquiryEmail: true } } } })
      : prisma.programme.findUnique({ where: { id: enrolment.targetId } }),
  ]);
  res.json({ record: { ...enrolment, type, status: enrolmentStatus(enrolment.status), member, programme: target } });
});

export function bookingDetail(req: AuthRequest, res: Response, next: NextFunction) {
  const type = String(req.query.type || "").toUpperCase();
  if (!type || type === "CONSULTATION") return next();
  return otherDetail(req, res);
}
