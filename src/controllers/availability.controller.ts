import { AuthRequest } from "../middleware/auth.middleware";
import { ScheduleError, addDays, dayPlan, localDate, parseSchedule, zonedToUtc } from "../services/availability";
import { getSchedule, listServices } from "../services/booking.service";
import { PlatformError, TOKEN_PRICE_INR, prisma, serializable } from "../services/platform.service";
import { handled } from "../utils/handled";

async function ownProfile(req: AuthRequest) {
  const profile = await prisma.practitionerProfile.findUnique({ where: { userId: req.user.userId } });
  if (!profile) throw new PlatformError(403, "PRACTITIONER_REQUIRED", "A practitioner profile is needed to manage availability.");
  return profile;
}

async function view(profile: Awaited<ReturnType<typeof ownProfile>>) {
  const [schedule, services, saved] = await Promise.all([
    getSchedule(prisma, profile.id),
    listServices(prisma, profile),
    prisma.practitionerService.count({ where: { practitionerId: profile.id, active: true } }),
  ]);
  return {
    schedule,
    services: services.map((item) => ({
      id: item.id,
      name: item.name,
      durationMinutes: item.durationMinutes,
      priceInr: item.priceInr === null ? null : Number(item.priceInr),
      tokens: item.tokens === null ? null : Number(item.tokens),
    })),
    usingProfileDefaults: !saved,
    tokenPriceInr: TOKEN_PRICE_INR,
    approvalStatus: profile.approvalStatus,
    visible: profile.isVisible,
    acceptingNewClients: profile.acceptingNewClients,
  };
}

export const getAvailability = handled(async (req, res) => {
  res.json(await view(await ownProfile(req)));
});

export const saveSchedule = handled(async (req, res) => {
  const profile = await ownProfile(req);
  let schedule: ReturnType<typeof parseSchedule>;
  try {
    schedule = parseSchedule(req.body);
  } catch (error) {
    if (error instanceof ScheduleError) throw new PlatformError(422, "INVALID_SCHEDULE", error.message);
    throw error;
  }
  const data = { ...schedule, rules: schedule.rules as object[], overrides: schedule.overrides as object[] };
  await prisma.practitionerSchedule.upsert({ where: { practitionerId: profile.id }, update: data, create: { practitionerId: profile.id, ...data } });
  res.json(await view(profile));
});

export const saveServices = handled(async (req, res) => {
  const profile = await ownProfile(req);
  const input = req.body?.services;
  if (!Array.isArray(input) || input.length > 12) throw new PlatformError(422, "INVALID_SERVICES", "Add up to 12 services.");
  const services = input.map((item: any) => {
    const name = String(item?.name || "").trim().slice(0, 80);
    const duration = Number(item?.durationMinutes);
    const price = Number(item?.priceInr);
    if (!name) throw new PlatformError(422, "INVALID_SERVICES", "Every service needs a name.");
    if (!Number.isInteger(duration) || duration < 5 || duration > 480) {
      throw new PlatformError(422, "INVALID_SERVICES", "Duration must be from 5 to 480 whole minutes.");
    }
    if (item?.priceInr === "" || item?.priceInr === null || !Number.isFinite(price) || price < 0 || price > 1000000 || Math.abs(price * 100 - Math.round(price * 100)) > 1e-6) {
      throw new PlatformError(422, "INVALID_SERVICES", "Enter a price in rupees with at most two decimals.");
    }
    return { id: typeof item.id === "string" ? item.id : "", name, durationMinutes: duration, priceInr: price };
  });
  await serializable(async (tx) => {
    const existing = await tx.practitionerService.findMany({ where: { practitionerId: profile.id, active: true }, select: { id: true } });
    const own = new Set(existing.map((item) => item.id));
    const kept = services.filter((item) => own.has(item.id)).map((item) => item.id);
    await tx.practitionerService.updateMany({ where: { practitionerId: profile.id, active: true, id: { notIn: kept } }, data: { active: false } });
    for (const { id, ...data } of services) {
      if (own.has(id)) await tx.practitionerService.update({ where: { id }, data });
      else await tx.practitionerService.create({ data: { practitionerId: profile.id, ...data } });
    }
  });
  res.json(await view(profile));
});

export const getMonth = handled(async (req, res) => {
  const profile = await ownProfile(req);
  const month = String(req.query.month || "");
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new PlatformError(422, "INVALID_MONTH", "Choose a month.");
  const schedule = await getSchedule(prisma, profile.id);
  if (!schedule) {
    res.json({ timeZone: null, days: [] });
    return;
  }
  const dates: string[] = [];
  for (let date = `${month}-01`; date.startsWith(month); date = addDays(date, 1)) dates.push(date);
  const from = zonedToUtc(dates[0], 0, schedule.timeZone, "start");
  const to = zonedToUtc(dates[dates.length - 1], 1440, schedule.timeZone, "end");
  const appointments = await prisma.appointment.findMany({
    where: { practitionerId: profile.id, status: { in: ["CONFIRMED", "COMPLETED"] }, scheduledStart: { gte: new Date(from), lt: new Date(to) } },
    select: { enquiryId: true, scheduledStart: true, scheduledEnd: true, status: true, user: { select: { fullName: true } } },
    orderBy: { scheduledStart: "asc" },
  });
  res.json({
    timeZone: schedule.timeZone,
    days: dates.map((date) => ({
      date,
      ...dayPlan(schedule, date),
      bookings: appointments.filter((item) => localDate(item.scheduledStart.getTime(), schedule.timeZone) === date)
        .map((item) => ({ inquiryId: item.enquiryId, start: item.scheduledStart, end: item.scheduledEnd, status: item.status, member: item.user.fullName })),
    })),
  });
});
