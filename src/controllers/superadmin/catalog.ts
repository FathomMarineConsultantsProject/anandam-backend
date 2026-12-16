import { Prisma } from "@prisma/client";
import { prisma } from "../../services/platform.service";
import { handled } from "../../utils/handled";
import { EXPORT_LIMIT, found, oneOf, optionalOf, pageOf, paging, searchTerm, sendCsv } from "./shared";

export const SOURCES = ["PRACTITIONER", "RESORT"] as const;

const propertyCode = (listingNumber: number) => `PR-${String(listingNumber).padStart(5, "0")}`;

function resortWhere(query: any): Prisma.ResortPropertyWhereInput {
  const q = searchTerm(query);
  const status = optionalOf(query.status, ["DRAFT", "PUBLISHED", "UNPUBLISHED", "SUSPENDED"] as const);
  const and: Prisma.ResortPropertyWhereInput[] = [];
  if (q) and.push({ OR: [{ name: q }, { city: q }, { enquiryEmail: q }, { owner: { user: { OR: [{ fullName: q }, { email: q }] } } }] });
  if (status === "SUSPENDED") and.push({ owner: { user: { status: "SUSPENDED" } } });
  else if (status) and.push({ status, owner: { user: { status: "ACTIVE" } } });
  if (query.propertyType) and.push({ propertyType: { equals: String(query.propertyType), mode: "insensitive" } });
  return { AND: and };
}

const resortListSelect = {
  id: true, listingNumber: true, name: true, propertyType: true, city: true, country: true, status: true, createdAt: true,
  rooms: { select: { quantity: true } },
  owner: { select: { user: { select: { id: true, fullName: true, email: true, status: true } } } },
} satisfies Prisma.ResortPropertySelect;

const presentResort = ({ rooms, owner, listingNumber, ...row }: Prisma.ResortPropertyGetPayload<{ select: typeof resortListSelect }>) => ({
  ...row,
  propertyId: propertyCode(listingNumber),
  location: [row.city, row.country].filter(Boolean).join(", "),
  rooms: rooms.reduce((sum, room) => sum + (room.quantity || 0), 0),
  registeredOn: row.createdAt,
  owner: owner.user,
  accountStatus: owner.user.status,
});

export const listResorts = handled(async (req, res) => {
  const { page, limit, skip, take } = paging(req.query);
  const where = resortWhere(req.query);
  const [rows, total, all, published, suspended] = await Promise.all([
    prisma.resortProperty.findMany({ where, skip, take, orderBy: { createdAt: "desc" }, select: resortListSelect }),
    prisma.resortProperty.count({ where }),
    prisma.resortProperty.count(),
    prisma.resortProperty.count({ where: { status: "PUBLISHED", owner: { user: { status: "ACTIVE" } } } }),
    prisma.resortProperty.count({ where: { owner: { user: { status: "SUSPENDED" } } } }),
  ]);
  res.json({ ...pageOf(rows.map(presentResort), total, page, limit), stats: { total: all, published, suspended, unpublished: all - published - suspended } });
});

export const exportResorts = handled(async (req, res) => {
  const rows = await prisma.resortProperty.findMany({ where: resortWhere(req.query), take: EXPORT_LIMIT, orderBy: { createdAt: "desc" }, select: resortListSelect });
  sendCsv(res, "resorts", [
    ["Property ID", (row) => row.propertyId], ["Property name", (row) => row.name], ["Type", (row) => row.propertyType],
    ["Location", (row) => row.location], ["Rooms", (row) => row.rooms], ["Owner", (row) => row.owner.fullName], ["Email", (row) => row.owner.email],
    ["Registered on", (row) => row.registeredOn], ["Status", (row) => row.status], ["Account", (row) => row.accountStatus],
  ], rows.map(presentResort));
});

export const getResort = handled(async (req, res) => {
  const property = found(await prisma.resortProperty.findUnique({
    where: { id: String(req.params.id) },
    include: {
      images: { orderBy: { sortOrder: "asc" }, select: { id: true, url: true, kind: true, roomTypeId: true } },
      rooms: { include: { beds: true } },
      events: { orderBy: { createdAt: "desc" }, select: { id: true, name: true, listingType: true, status: true, price: true, currency: true, maxParticipants: true } },
      owner: { select: { user: { select: { id: true, fullName: true, email: true, status: true, contactNumber: true } } } },
    },
  }), "Resort");
  const [reservations, total] = await Promise.all([
    prisma.resortReservation.findMany({ where: { propertyId: property.id }, orderBy: { createdAt: "desc" }, take: 20, select: { id: true, bookingReference: true, guestName: true, status: true, checkInDate: true, checkOutDate: true, createdAt: true } }),
    prisma.resortReservation.count({ where: { propertyId: property.id } }),
  ]);
  const { owner, listingNumber, ...rest } = property;
  res.json({ record: { ...rest, propertyId: propertyCode(listingNumber), owner: owner.user, bookings: { total, recent: reservations } } });
});

type ProgrammeRow = {
  id: string; source: (typeof SOURCES)[number]; name: string; createdBy: string; type: string; location: string;
  startDate: Date | null; endDate: Date | null; enrolled: number; capacity: number | null; price: number; currency: string; status: string; createdAt: Date;
};

export async function enrolmentCounts(source: (typeof SOURCES)[number], ids: string[]) {
  const groups = await prisma.programmeEnrolment.groupBy({ by: ["targetId"], where: { source, targetId: { in: ids }, status: { not: "CANCELLED" } }, _count: { _all: true } });
  return new Map(groups.map((item) => [item.targetId, item._count._all]));
}

const practitionerStatus = (status: string, endDate: Date | null) =>
  status === "PUBLISHED" && endDate && endDate.getTime() < Date.now() ? "COMPLETED" : status;

async function creators(practitionerIds: string[]) {
  const rows = await prisma.practitionerProfile.findMany({ where: { id: { in: practitionerIds } }, select: { id: true, professionalTitle: true, practitionerType: true, user: { select: { id: true, fullName: true, email: true } } } });
  return new Map(rows.map((row) => [row.id, row]));
}

async function practitionerRows(): Promise<ProgrammeRow[]> {
  const programmes = await prisma.programme.findMany({ orderBy: { createdAt: "desc" }, take: EXPORT_LIMIT });
  const [people, counts] = await Promise.all([creators(programmes.map((item) => item.practitionerId)), enrolmentCounts("PRACTITIONER", programmes.map((item) => item.id))]);
  return programmes.map((item) => ({
    id: item.id, source: "PRACTITIONER", name: item.name, createdBy: people.get(item.practitionerId)?.user.fullName || "Removed practitioner",
    type: item.type, location: item.format === "ONLINE" ? "Online" : item.venue || (item.format === "HYBRID" ? "Hybrid" : "In-person"),
    startDate: item.startDate, endDate: item.endDate, enrolled: counts.get(item.id) || 0, capacity: item.capacity,
    price: Number(item.price), currency: item.currency, status: practitionerStatus(item.status, item.endDate), createdAt: item.createdAt,
  }));
}

async function resortRows(): Promise<ProgrammeRow[]> {
  const events = await prisma.resortEvent.findMany({
    orderBy: { createdAt: "desc" }, take: EXPORT_LIMIT,
    include: { property: { select: { name: true, city: true, country: true } }, occurrences: { select: { startAt: true, endAt: true } } },
  });
  const counts = await enrolmentCounts("RESORT", events.map((item) => item.id));
  return events.map((item) => {
    const starts = item.occurrences.map((occurrence) => occurrence.startAt.getTime());
    const ends = item.occurrences.map((occurrence) => occurrence.endAt.getTime());
    const endDate = ends.length ? new Date(Math.max(...ends)) : null;
    return {
      id: item.id, source: "RESORT", name: item.name || "Untitled", createdBy: item.property.name || "Unnamed resort",
      type: item.listingType || "EVENT", location: [item.property.city, item.property.country].filter(Boolean).join(", ") || item.venue || "",
      startDate: starts.length ? new Date(Math.min(...starts)) : null, endDate, enrolled: counts.get(item.id) || 0, capacity: item.maxParticipants,
      price: Number(item.price || 0), currency: item.currency, status: practitionerStatus(item.status, endDate), createdAt: item.createdAt,
    };
  });
}

async function allProgrammes() {
  const [practitioner, resort] = await Promise.all([practitionerRows(), resortRows()]);
  return { practitioner, resort };
}

function filterProgrammes(rows: ProgrammeRow[], query: any) {
  const q = String(query.q || "").trim().toLowerCase().slice(0, 100);
  const type = String(query.type || "").toUpperCase();
  const status = String(query.status || "").toUpperCase();
  const from = query.from ? Date.parse(String(query.from)) : NaN;
  const to = query.to ? Date.parse(String(query.to)) + 86399999 : NaN;
  return rows.filter((row) =>
    (!q || row.name.toLowerCase().includes(q) || row.createdBy.toLowerCase().includes(q)) &&
    (!type || row.type === type) &&
    (!status || row.status === status) &&
    (Number.isNaN(from) || Boolean(row.startDate && row.startDate.getTime() >= from)) &&
    (Number.isNaN(to) || Boolean(row.startDate && row.startDate.getTime() <= to)));
}

export const listProgrammes = handled(async (req, res) => {
  const source = oneOf(req.query.source, SOURCES, "Source", "PRACTITIONER");
  const { page, limit, skip, take } = paging(req.query);
  const everything = await allProgrammes();
  const rows = filterProgrammes(source === "RESORT" ? everything.resort : everything.practitioner, req.query);
  const all = [...everything.practitioner, ...everything.resort];
  res.json({
    ...pageOf(rows.slice(skip, skip + take), rows.length, page, limit),
    stats: {
      total: all.length,
      active: all.filter((row) => row.status === "PUBLISHED").length,
      completed: all.filter((row) => row.status === "COMPLETED").length,
      enrolments: all.reduce((sum, row) => sum + row.enrolled, 0),
    },
  });
});

export const exportProgrammes = handled(async (req, res) => {
  const source = oneOf(req.query.source, SOURCES, "Source", "PRACTITIONER");
  const rows = filterProgrammes(source === "RESORT" ? await resortRows() : await practitionerRows(), req.query);
  sendCsv(res, "programmes", [
    ["Programme", (row) => row.name], ["Created by", (row) => row.createdBy], ["Type", (row) => row.type], ["Location", (row) => row.location],
    ["Start date", (row) => row.startDate], ["Enrolled", (row) => row.enrolled], ["Capacity", (row) => row.capacity], ["Price", (row) => row.price],
    ["Currency", (row) => row.currency], ["Status", (row) => row.status],
  ], rows);
});

export const getProgramme = handled(async (req, res) => {
  const id = String(req.params.id);
  const source = oneOf(req.query.source, SOURCES, "Source", "PRACTITIONER");
  const enrolled = (await enrolmentCounts(source, [id])).get(id) || 0;
  if (source === "PRACTITIONER") {
    const programme = found(await prisma.programme.findUnique({ where: { id } }), "Programme");
    const creator = (await creators([programme.practitionerId])).get(programme.practitionerId);
    res.json({
      record: {
        ...programme, source, status: practitionerStatus(programme.status, programme.endDate), enrolled,
        availableSeats: programme.capacity === null ? null : Math.max(0, programme.capacity - enrolled),
        createdBy: creator ? { practitionerId: creator.id, name: creator.user.fullName, speciality: creator.professionalTitle || creator.practitionerType } : null,
      },
    });
    return;
  }
  const event = found(await prisma.resortEvent.findUnique({
    where: { id },
    include: {
      property: { select: { id: true, name: true, addressLine1: true, city: true, country: true } },
      occurrences: { orderBy: { startAt: "asc" } },
      images: { orderBy: { sortOrder: "asc" }, select: { id: true, url: true, kind: true } },
      allocations: { include: { roomType: { select: { id: true, name: true, maxAdults: true } } } },
    },
  }), "Programme");
  const endDate = event.occurrences.length ? new Date(Math.max(...event.occurrences.map((item) => item.endAt.getTime()))) : null;
  res.json({
    record: {
      ...event, source, status: practitionerStatus(event.status, endDate), enrolled,
      availableSeats: event.maxParticipants === null ? null : Math.max(0, event.maxParticipants - enrolled),
      createdBy: { resortId: event.property.id, name: event.property.name, location: [event.property.city, event.property.country].filter(Boolean).join(", ") },
    },
  });
});

export const listEnrolments = handled(async (req, res) => {
  const id = String(req.params.id);
  const source = oneOf(req.query.source, SOURCES, "Source", "PRACTITIONER");
  const { page, limit, skip, take } = paging(req.query);
  found(source === "RESORT"
    ? await prisma.resortEvent.findUnique({ where: { id }, select: { id: true } })
    : await prisma.programme.findUnique({ where: { id }, select: { id: true } }), "Programme");
  const where = { source, targetId: id };
  const [rows, total] = await Promise.all([
    prisma.programmeEnrolment.findMany({ where, skip, take, orderBy: { createdAt: "desc" } }),
    prisma.programmeEnrolment.count({ where }),
  ]);
  const users = await prisma.user.findMany({ where: { id: { in: rows.map((item) => item.userId) } }, select: { id: true, fullName: true, email: true } });
  const byId = new Map(users.map((item) => [item.id, item]));
  res.json(pageOf(rows.map((item) => ({ id: item.id, status: item.status, enrolledAt: item.createdAt, user: byId.get(item.userId) || null })), total, page, limit));
});
