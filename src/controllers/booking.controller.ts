import { addDays, checkSlot, localDate, slotsBetween } from "../services/availability";
import { busyIntervals, createBooking, getSchedule, listServices, sweepQuietly } from "../services/booking.service";
import { bookablePractitionerWhere } from "../services/practitionerVisibility";
import {
  FREE_INTRO_MINUTES,
  PlatformError,
  TOKEN_PRICE_INR,
  getPlatformSettings,
  hasUsedFreeIntro,
  prisma,
} from "../services/platform.service";
import { getTokenBalance, tokenNumber } from "../services/token.service";
import { handled } from "../utils/handled";

const DAY = 86400000;

async function bookable(reference: unknown) {
  const value = String(reference || "");
  const practitioner = await prisma.practitionerProfile.findFirst({
    where: { AND: [bookablePractitionerWhere, { OR: [{ id: value }, { slug: value }] }] },
    include: { user: { select: { fullName: true, avatarMode: true, avatarId: true } } },
  });
  if (!practitioner) throw new PlatformError(404, "PRACTITIONER_UNAVAILABLE", "This practitioner is currently unavailable.");
  return practitioner;
}

async function offer(userId: string, practitioner: Awaited<ReturnType<typeof bookable>>) {
  const [settings, services, used] = await Promise.all([
    getPlatformSettings(),
    listServices(prisma, practitioner),
    hasUsedFreeIntro(prisma, userId, practitioner.id),
  ]);
  const intro = settings.freeIntroEnabled && !used
    ? [{ id: "intro", name: "Free intro", durationMinutes: FREE_INTRO_MINUTES, priceInr: 0, tokens: 0, bookable: true }]
    : [];
  return {
    settings,
    services: [...intro, ...services.map((item) => ({
      id: item.id,
      name: item.name,
      durationMinutes: item.durationMinutes,
      priceInr: item.priceInr === null ? null : Number(item.priceInr),
      tokens: item.tokens === null ? null : Number(item.tokens),
      bookable: item.bookable,
    }))],
  };
}

export const getQuote = handled(async (req, res) => {
  const userId = req.user.userId;
  const practitioner = await bookable(req.query.practitionerId);
  const [{ settings, services }, schedule, balance] = await Promise.all([
    offer(userId, practitioner),
    getSchedule(prisma, practitioner.id),
    getTokenBalance(userId),
  ]);
  res.json({
    practitioner: { id: practitioner.id, slug: practitioner.slug, name: practitioner.user.fullName, ownProfile: practitioner.userId === userId, profileImageUrl: practitioner.profileImageUrl, user: { avatarMode: practitioner.user.avatarMode, avatarId: practitioner.user.avatarId } },
    services,
    hasAvailability: Boolean(schedule && (schedule.rules.length || schedule.overrides.some((item) => item.kind === "CUSTOM"))),
    timeZone: schedule?.timeZone || null,
    horizonDays: schedule?.horizonDays || null,
    minNoticeMinutes: schedule?.minNoticeMinutes ?? null,
    tokenBalance: tokenNumber(balance),
    tokenPriceInr: TOKEN_PRICE_INR,
    policy: {
      platformFeePercent: settings.platformFeePercent,
      confirmationHours: settings.confirmationHours,
      proposalHours: settings.proposalHours,
      freeCancellationHours: settings.freeCancellationHours,
      lateCancellationRefundPercent: settings.lateCancellationRefundPercent,
      earningsClearanceHours: settings.earningsClearanceHours,
    },
  });
});

async function ownEnquiry(userId: string, reference: unknown) {
  if (!reference) return undefined;
  const enquiry = await prisma.marketplaceEnquiry.findFirst({ where: { id: String(reference), userId }, select: { id: true } });
  return enquiry?.id;
}

export const getSlots = handled(async (req, res) => {
  const excluded = await ownEnquiry(req.user.userId, req.query.inquiryId);
  const practitioner = await bookable(req.query.practitionerId);
  const { services } = await offer(req.user.userId, practitioner);
  const service = services.find((item) => item.id === String(req.query.serviceId || "default"));
  const minutes = Number(req.query.minutes);
  const duration = Number.isInteger(minutes) && minutes >= 5 && minutes <= 480 ? minutes : service?.durationMinutes;
  if (!duration) throw new PlatformError(404, "SERVICE_NOT_FOUND", "That service is no longer offered.");
  await sweepQuietly(practitioner.userId);
  const schedule = await getSchedule(prisma, practitioner.id);
  if (!schedule) {
    res.json({ slots: [], timeZone: null });
    return;
  }

  if (req.query.start) {
    const start = Date.parse(String(req.query.start));
    if (!Number.isFinite(start)) throw new PlatformError(422, "INVALID_TIME", "Choose a date and time.");
    const busy = await busyIntervals(prisma, practitioner.id, start, start + duration * 60000, excluded);
    res.json({ problem: checkSlot(schedule, start, duration, busy), timeZone: schedule.timeZone });
    return;
  }

  const from = Date.parse(String(req.query.from || "")) || Date.now();
  const requested = Date.parse(String(req.query.to || "")) || from + 31 * DAY;
  const to = Math.min(requested, from + 45 * DAY);
  const busy = await busyIntervals(prisma, practitioner.id, from, to, excluded);
  res.json({
    slots: slotsBetween(schedule, from, to, duration, busy).slice(0, 2000).map((value) => new Date(value).toISOString()),
    timeZone: schedule.timeZone,
    lastDate: addDays(localDate(Date.now(), schedule.timeZone), schedule.horizonDays),
  });
});

export const postBooking = handled(async (req, res) => {
  const { enquiry, duplicate } = await createBooking(req.user.userId, req.body);
  res.status(duplicate ? 200 : 201).json({ inquiryId: enquiry.id, duplicate });
});
