import { Prisma } from "@prisma/client";
import {
  Interval,
  Schedule,
  SlotProblem,
  checkSlot,
  isTimeOff,
  isTimeZone,
  overlapsBusy,
} from "./availability";
import {
  CONFIRM_WINDOW_HOURS,
  FREE_INTRO_MINUTES,
  JOIN_LATE_MINUTES,
  PlatformError,
  TOKEN_PRICE_INR,
  Tx,
  adjustHeldPayment,
  applyBookingTerms,
  cancellationRefundPercent,
  getPlatformSettings,
  hasUsedFreeIntro,
  holdPayment,
  prisma,
  refundPayment,
  releasePayment,
  serializable,
  sessionTokenPrice,
  settleCancellation,
} from "./platform.service";
import { addEvent, notify, notifyAdmins } from "./records";
import { bookablePractitionerWhere, canEngage, NOT_APPROVED_RESPONSE } from "./practitionerVisibility";
import { sealField } from "../utils/messageCrypto";

const MINUTE = 60000;
const HOUR = 3600000;
const MAX_DURATION = 480;

const SLOT_MESSAGES: Record<SlotProblem, string> = {
  PAST: "Choose a time in the future.",
  NOTICE: "That time is inside the practitioner's minimum notice period.",
  HORIZON: "That date is further ahead than the practitioner accepts bookings.",
  OUTSIDE_AVAILABILITY: "The whole session does not fit inside the practitioner's availability.",
  BUSY: "That time has just been taken or overlaps another session.",
};

export const slotError = (problem: SlotProblem) =>
  new PlatformError(409, problem === "BUSY" ? "SLOT_TAKEN" : "SLOT_UNAVAILABLE", SLOT_MESSAGES[problem]);

const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) || null : null);

const earliest = (...values: Array<number | null | undefined>) =>
  new Date(Math.min(...values.filter((value): value is number => Boolean(value))));

export async function lockPractitioner(tx: Tx, practitionerId: string) {
  await tx.$queryRaw`SELECT "id" FROM "PractitionerProfile" WHERE "id" = ${practitionerId} FOR UPDATE`;
}

export function toSchedule(row: Prisma.PractitionerScheduleGetPayload<{}> | null): Schedule | null {
  if (!row) return null;
  return {
    timeZone: row.timeZone,
    bufferBeforeMinutes: row.bufferBeforeMinutes,
    bufferAfterMinutes: row.bufferAfterMinutes,
    minNoticeMinutes: row.minNoticeMinutes,
    horizonDays: row.horizonDays,
    startIntervalMinutes: row.startIntervalMinutes,
    rules: row.rules as unknown as Schedule["rules"],
    overrides: row.overrides as unknown as Schedule["overrides"],
  };
}

export const getSchedule = async (tx: Tx, practitionerId: string) =>
  toSchedule(await tx.practitionerSchedule.findUnique({ where: { practitionerId } }));

export async function busyIntervals(tx: Tx, practitionerId: string, from: number, to: number, excludeEnquiryId?: string): Promise<Interval[]> {
  const margin = 24 * HOUR;
  const window = { gte: new Date(from - margin), lte: new Date(to + margin) };
  const now = new Date();
  const other = excludeEnquiryId ? { not: excludeEnquiryId } : undefined;
  const [appointments, requests, proposals] = await Promise.all([
    tx.appointment.findMany({
      where: { practitionerId, status: "CONFIRMED", scheduledStart: window, enquiryId: other },
      select: { scheduledStart: true, scheduledEnd: true },
    }),
    tx.marketplaceEnquiry.findMany({
      where: { practitionerId, bookingFlow: true, status: "PENDING", expiresAt: { gt: now }, requestedStart: window, id: other },
      select: { requestedStart: true, requestedEnd: true },
    }),
    tx.sessionProposal.findMany({
      where: { status: "PENDING", expiresAt: { gt: now }, proposedStart: window, enquiry: { practitionerId, id: other } },
      select: { proposedStart: true, durationMinutes: true },
    }),
  ]);
  return [
    ...appointments.map((item) => ({ start: item.scheduledStart.getTime(), end: item.scheduledEnd.getTime() })),
    ...requests.map((item) => ({ start: item.requestedStart.getTime(), end: item.requestedEnd.getTime() })),
    ...proposals.map((item) => ({ start: item.proposedStart.getTime(), end: item.proposedStart.getTime() + item.durationMinutes * MINUTE })),
  ];
}

async function assertFree(tx: Tx, practitionerId: string, start: number, durationMinutes: number, excludeEnquiryId?: string) {
  if (start <= Date.now()) throw slotError("PAST");
  const end = start + durationMinutes * MINUTE;
  const schedule = await getSchedule(tx, practitionerId);
  const busy = await busyIntervals(tx, practitionerId, start, end, excludeEnquiryId);
  if (overlapsBusy(schedule || { bufferBeforeMinutes: 0, bufferAfterMinutes: 0 }, start, end, busy)) throw slotError("BUSY");
  if (schedule && isTimeOff(schedule, start, end)) {
    throw new PlatformError(409, "SLOT_UNAVAILABLE", "The practitioner is away on that date.");
  }
}

async function assertBookableSlot(tx: Tx, practitionerId: string, start: number, durationMinutes: number, excludeEnquiryId?: string) {
  const schedule = await getSchedule(tx, practitionerId);
  if (!schedule) throw new PlatformError(409, "NO_AVAILABILITY", "This practitioner has not published availability yet.");
  const busy = await busyIntervals(tx, practitionerId, start, start + durationMinutes * MINUTE, excludeEnquiryId);
  const problem = checkSlot(schedule, start, durationMinutes, busy);
  if (problem) throw slotError(problem);
}

export async function listServices(
  tx: Tx,
  practitioner: { id: string; sessionDurationMinutes: number; sessionPrice: Prisma.Decimal | null; currency: string }
) {
  const saved = await tx.practitionerService.findMany({ where: { practitionerId: practitioner.id, active: true }, orderBy: { createdAt: "asc" } });
  const source = saved.length
    ? saved.map((item) => ({ id: item.id, name: item.name, durationMinutes: item.durationMinutes, priceInr: item.priceInr, currency: "INR" }))
    : [{ id: "default", name: "Standard session", durationMinutes: practitioner.sessionDurationMinutes, priceInr: practitioner.sessionPrice, currency: practitioner.currency || "INR" }];
  return source.map((item) => {
    const free = item.priceInr !== null && new Prisma.Decimal(item.priceInr).isZero();
    const tokens = free ? new Prisma.Decimal(0) : sessionTokenPrice(item.priceInr, item.currency);
    return { ...item, tokens, bookable: tokens !== null };
  });
}

export async function resolveService(tx: Tx, userId: string, practitioner: Parameters<typeof listServices>[1], serviceId: string) {
  if (serviceId === "intro") {
    const settings = await getPlatformSettings(tx);
    if (!settings.freeIntroEnabled || await hasUsedFreeIntro(tx, userId, practitioner.id)) {
      throw new PlatformError(409, "FREE_INTRO_UNAVAILABLE", "The free intro session is not available. Choose a standard session.");
    }
    return { id: "intro", name: "Free intro", durationMinutes: FREE_INTRO_MINUTES, priceInr: new Prisma.Decimal(0), tokens: new Prisma.Decimal(0), freeIntro: true };
  }
  const service = (await listServices(tx, practitioner)).find((item) => item.id === serviceId);
  if (!service) throw new PlatformError(404, "SERVICE_NOT_FOUND", "That service is no longer offered.");
  if (!service.bookable) throw new PlatformError(409, "PRICE_ON_REQUEST", "This service has no INR price, so send an enquiry instead.");
  return { ...service, freeIntro: false };
}

function consent(expected: unknown, tokens: Prisma.Decimal, code: string, message: string) {
  let matches = false;
  try {
    matches = expected !== undefined && expected !== null && expected !== "" && new Prisma.Decimal(String(expected)).eq(tokens);
  } catch {
    matches = false;
  }
  if (!matches) throw new PlatformError(409, code, message, { requiredTokens: Number(tokens) });
}

export async function createBooking(userId: string, input: any) {
  const key = text(input?.idempotencyKey, 80);
  if (!key || key.length < 8) throw new PlatformError(422, "MISSING_IDEMPOTENCY_KEY", "Refresh the page and try again.");
  const start = Date.parse(input?.start);
  if (!Number.isFinite(start)) throw new PlatformError(422, "INVALID_TIME", "Choose a date and time.");
  if (!isTimeZone(input?.timeZone)) throw new PlatformError(422, "INVALID_TIMEZONE", "Your timezone could not be read.");
  if (input?.acceptTerms !== true) throw new PlatformError(422, "TERMS_NOT_ACCEPTED", "Accept the booking rules before confirming.");

  const previous = () => prisma.marketplaceEnquiry.findUnique({ where: { userId_idempotencyKey: { userId, idempotencyKey: key } } });
  const existing = await previous();
  if (existing) return { enquiry: existing, duplicate: true };

  try {
    const enquiry = await serializable(async (tx) => {
      const practitioner = await tx.practitionerProfile.findFirst({
        where: { ...bookablePractitionerWhere, id: String(input.practitionerId || "") },
        include: { user: { select: { fullName: true } } },
      });
      if (!practitioner) throw new PlatformError(404, "PRACTITIONER_UNAVAILABLE", "This practitioner is currently unavailable.");
      if (practitioner.userId === userId) throw new PlatformError(422, "OWN_PROFILE", "You cannot book your own profile.");
      await lockPractitioner(tx, practitioner.id);

      const service = await resolveService(tx, userId, practitioner, String(input.serviceId || "default"));
      consent(input.expectedTokens, service.tokens, "PRICE_CHANGED", "The price has changed. Review it and confirm again.");
      await assertBookableSlot(tx, practitioner.id, start, service.durationMinutes);

      const settings = await getPlatformSettings(tx);
      const expiresAt = earliest(Date.now() + settings.confirmationHours * HOUR, start);
      const created = await tx.marketplaceEnquiry.create({
        data: {
          userId,
          practitionerId: practitioner.id,
          bookingFlow: true,
          idempotencyKey: key,
          serviceId: service.id,
          serviceName: service.name,
          quotedTokens: service.tokens,
          freeIntro: service.freeIntro,
          supportTopic: text(input.supportTopic, 120) || service.name,
          message: sealField(text(input.message, 2000)),
          requestedStart: new Date(start),
          requestedEnd: new Date(start + service.durationMinutes * MINUTE),
          timeZone: input.timeZone,
          preferredLanguage: text(input.preferredLanguage, 40),
          port: text(input.port, 80) || null,
          expiresAt,
          status: "PENDING",
        },
      });
      if (service.tokens.gt(0)) {
        await holdPayment(tx, { enquiryId: created.id, payerId: userId, providerUserId: practitioner.userId, tokens: service.tokens, settings });
      }
      await addEvent(tx, created.id, userId, "REQUESTED");
      await notify(tx, practitioner.userId, "NEW_ENQUIRY", "New booking request", "A member asked to book a session. Respond before it expires.", created.id);
      return created;
    });
    return { enquiry, duplicate: false };
  } catch (error) {
    const saved = await previous();
    if (saved) return { enquiry: saved, duplicate: true };
    throw error;
  }
}

const actionInclude = {
  practitioner: { include: { user: { select: { status: true } } } },
  appointment: true,
  payment: true,
  proposals: { where: { status: "PENDING" as const }, orderBy: { createdAt: "desc" as const } },
} satisfies Prisma.MarketplaceEnquiryInclude;

type Loaded = Prisma.MarketplaceEnquiryGetPayload<{ include: typeof actionInclude }>;
type Side = "MEMBER" | "PRACTITIONER";

function isOverdue(enquiry: Loaded, now = Date.now()) {
  const request = enquiry.status === "PENDING" && enquiry.expiresAt && enquiry.expiresAt.getTime() <= now;
  return Boolean(request || enquiry.proposals.some((item) => item.expiresAt && item.expiresAt.getTime() <= now));
}

async function withBooking<T>(userId: string, reference: string, run: (tx: Tx, enquiry: Loaded, side: Side) => Promise<T>) {
  const found = await prisma.marketplaceEnquiry.findFirst({
    where: {
      AND: [
        { OR: [{ userId }, { practitioner: { userId } }] },
        { OR: [{ id: reference }, { appointment: { is: { id: reference } } }] },
      ],
    },
    select: { id: true, practitionerId: true },
  });
  if (!found) throw new PlatformError(404, "INQUIRY_NOT_FOUND", "Inquiry not found.");
  await expireOne(found.id);
  return serializable(async (tx) => {
    await lockPractitioner(tx, found.practitionerId);
    const enquiry = await tx.marketplaceEnquiry.findUniqueOrThrow({ where: { id: found.id }, include: actionInclude });
    if (isOverdue(enquiry)) throw new PlatformError(409, "REQUEST_EXPIRED", "This request has just expired. Refresh to see the latest state.");
    return run(tx, enquiry, enquiry.userId === userId ? "MEMBER" : "PRACTITIONER");
  });
}

function assertEngageable(enquiry: Loaded) {
  if (enquiry.practitioner.user.status !== "ACTIVE" || !canEngage({ approvalStatus: enquiry.practitioner.approvalStatus, role: "PRACTITIONER" })) {
    throw new PlatformError(409, NOT_APPROVED_RESPONSE.code, NOT_APPROVED_RESPONSE.message);
  }
}

const otherParty = (enquiry: Loaded, side: Side) => (side === "MEMBER" ? enquiry.practitioner.userId : enquiry.userId);

export function proposalTokens(
  enquiry: { freeIntro: boolean },
  proposal: { sessionFee: Prisma.Decimal | null; currency: string }
) {
  if (enquiry.freeIntro) return new Prisma.Decimal(0);
  return sessionTokenPrice(proposal.sessionFee, proposal.currency) || new Prisma.Decimal(0);
}

export async function acceptBooking(userId: string, reference: string, input: { proposalId?: string; expectedTokens?: unknown } = {}) {
  return withBooking(userId, reference, async (tx, enquiry, side) => {
    assertEngageable(enquiry);
    const proposal = input.proposalId ? enquiry.proposals.find((item) => item.id === input.proposalId) : null;
    if (input.proposalId) {
      const author = side === "MEMBER" ? "PRACTITIONER" : "USER";
      const waiting = side === "MEMBER" ? "TIME_PROPOSED" : "RESCHEDULE_REQUESTED";
      if (!proposal || proposal.proposedBy !== author || enquiry.status !== waiting) {
        throw new PlatformError(409, "PROPOSAL_NOT_ACTIVE", "That suggested time is no longer waiting for your reply.");
      }
    } else if (side !== "PRACTITIONER" || enquiry.status !== "PENDING" || enquiry.appointment) {
      throw new PlatformError(409, "NOT_AWAITING_ACCEPTANCE", "This request is not waiting for you to accept it.");
    }

    const start = proposal ? proposal.proposedStart : enquiry.requestedStart;
    if (!start || (!proposal && !enquiry.requestedEnd)) {
      throw new PlatformError(409, "NO_REQUESTED_TIME", "This request does not contain a session time.");
    }
    const duration = enquiry.freeIntro
      ? FREE_INTRO_MINUTES
      : proposal ? proposal.durationMinutes : Math.round((enquiry.requestedEnd.getTime() - start.getTime()) / MINUTE);
    await assertFree(tx, enquiry.practitionerId, start.getTime(), duration, enquiry.id);

    const held = enquiry.payment?.status === "HELD" ? enquiry.payment : null;
    if (proposal && (held || (enquiry.bookingFlow && !enquiry.appointment))) {
      const required = proposal.sessionFee === null && held ? held.amount : proposalTokens(enquiry, proposal);
      const current = held ? held.amount : new Prisma.Decimal(0);
      if (!required.eq(current)) {
        if (side !== "MEMBER") throw new PlatformError(409, "CONSENT_REQUIRED", "The price differs, so the member has to agree to it.");
        consent(input.expectedTokens, required, "CONSENT_REQUIRED", "The price is different. Confirm the new amount to accept.");
        if (required.isZero()) await refundPayment(tx, held.id, { actorId: userId });
        else if (held) await adjustHeldPayment(tx, held.id, required, userId);
        else {
          await holdPayment(tx, {
            enquiryId: enquiry.id, payerId: enquiry.userId, providerUserId: enquiry.practitioner.userId,
            tokens: required, settings: await getPlatformSettings(tx),
          });
        }
      }
    }

    await tx.sessionProposal.updateMany({
      where: { enquiryId: enquiry.id, status: "PENDING", ...(proposal ? { NOT: { id: proposal.id } } : {}) },
      data: { status: "SUPERSEDED", respondedAt: new Date() },
    });
    if (proposal) await tx.sessionProposal.update({ where: { id: proposal.id }, data: { status: "ACCEPTED", respondedAt: new Date() } });

    const timing = { scheduledStart: start, scheduledEnd: new Date(start.getTime() + duration * MINUTE) };
    const terms = {
      timeZone: proposal ? proposal.timeZone : enquiry.timeZone,
      sessionType: proposal?.sessionType || enquiry.appointment?.sessionType || "VIDEO",
      sessionFee: proposal
        ? proposal.sessionFee ?? enquiry.appointment?.sessionFee ?? null
        : enquiry.bookingFlow ? enquiry.quotedTokens.mul(TOKEN_PRICE_INR) : enquiry.practitioner.sessionPrice,
      currency: proposal ? proposal.currency : enquiry.bookingFlow ? "INR" : enquiry.practitioner.currency || "INR",
      status: "CONFIRMED" as const,
      cancelledAt: null,
    };
    const appointment = await tx.appointment.upsert({
      where: { enquiryId: enquiry.id },
      update: { ...timing, ...terms },
      create: { enquiryId: enquiry.id, userId: enquiry.userId, practitionerId: enquiry.practitionerId, ...timing, ...terms },
    });
    await tx.marketplaceEnquiry.update({ where: { id: enquiry.id }, data: { status: "CONFIRMED", expiresAt: null, closedAt: null, closedReason: null } });

    const saved = await applyBookingTerms(tx, appointment.id);
    await addEvent(tx, enquiry.id, userId, enquiry.appointment ? "RESCHEDULED" : "CONFIRMED");
    await notify(tx, otherParty(enquiry, side), proposal ? "SESSION_CONFIRMED" : "ENQUIRY_ACCEPTED",
      enquiry.appointment ? "Session rescheduled" : "Booking confirmed",
      proposal ? "Your suggested session time was accepted." : "The practitioner accepted your requested session time.", enquiry.id);
    await notify(tx, userId, "SESSION_CONFIRMED", enquiry.appointment ? "Session rescheduled" : "Session confirmed", "The session is scheduled.", enquiry.id);
    return saved;
  });
}

export async function proposeTime(userId: string, reference: string, input: any, proposalId?: string) {
  const start = Date.parse(input?.proposedStart);
  if (!Number.isFinite(start) || start % MINUTE !== 0) throw new PlatformError(400, "INVALID_TIME", "Choose a valid date and time.");
  if (!isTimeZone(input?.timeZone)) throw new PlatformError(400, "INVALID_TIMEZONE", "Choose a valid timezone.");
  const requested = input.proposedEnd ? Math.round((Date.parse(input.proposedEnd) - start) / MINUTE) : Number(input.durationMinutes);

  return withBooking(userId, reference, async (tx, enquiry, side) => {
    assertEngageable(enquiry);
    const appointment = enquiry.appointment;
    const allowed = side === "MEMBER" ? ["TIME_PROPOSED", "CONFIRMED"] : ["PENDING", "RESCHEDULE_REQUESTED", "CONFIRMED"];
    if (!allowed.includes(enquiry.status) || (appointment && appointment.status !== "CONFIRMED")) {
      throw new PlatformError(409, "CANNOT_PROPOSE", "A new time cannot be suggested in the current state.");
    }
    if (appointment && appointment.scheduledStart.getTime() <= Date.now()) {
      throw new PlatformError(409, "SESSION_STARTED", "A session cannot be moved after its start time.");
    }
    const active = enquiry.proposals.find((item) => item.proposedBy === (side === "MEMBER" ? "PRACTITIONER" : "USER"));
    if (proposalId && active?.id !== proposalId) throw new PlatformError(404, "PROPOSAL_NOT_ACTIVE", "Active proposal not found.");

    const bookedMinutes = appointment
      ? Math.round((appointment.scheduledEnd.getTime() - appointment.scheduledStart.getTime()) / MINUTE)
      : active?.durationMinutes ?? (enquiry.requestedEnd && enquiry.requestedStart
        ? Math.round((enquiry.requestedEnd.getTime() - enquiry.requestedStart.getTime()) / MINUTE)
        : null);
    const duration = enquiry.freeIntro ? FREE_INTRO_MINUTES : enquiry.bookingFlow && side === "MEMBER" ? bookedMinutes : requested;
    if (!Number.isInteger(duration) || duration < 5 || duration > MAX_DURATION) {
      throw new PlatformError(400, "INVALID_DURATION", `Duration must be from 5 to ${MAX_DURATION} minutes.`);
    }

    const previousFee = active?.sessionFee ?? appointment?.sessionFee
      ?? (enquiry.bookingFlow ? enquiry.quotedTokens.mul(TOKEN_PRICE_INR) : enquiry.practitioner.sessionPrice);
    let fee: Prisma.Decimal.Value | null = previousFee ?? null;
    let currency = active?.currency || appointment?.currency || enquiry.practitioner.currency || "INR";
    if (side === "PRACTITIONER" && input.sessionFee !== undefined && input.sessionFee !== null && input.sessionFee !== "") {
      if (!Number.isFinite(Number(input.sessionFee)) || Number(input.sessionFee) < 0) {
        throw new PlatformError(400, "INVALID_FEE", "Session fee must be a valid amount.");
      }
      fee = new Prisma.Decimal(String(input.sessionFee)).toDecimalPlaces(2);
      currency = String(input.currency || currency).trim().toUpperCase();
    }
    if (enquiry.bookingFlow) currency = "INR";
    if (enquiry.freeIntro) fee = 0;

    if (side === "MEMBER" && enquiry.bookingFlow) await assertBookableSlot(tx, enquiry.practitionerId, start, duration, enquiry.id);
    else await assertFree(tx, enquiry.practitionerId, start, duration, enquiry.id);

    const settings = await getPlatformSettings(tx);
    const expiresAt = earliest(Date.now() + settings.proposalHours * HOUR, start, appointment?.scheduledStart.getTime());
    await tx.sessionProposal.updateMany({ where: { enquiryId: enquiry.id, status: "PENDING" }, data: { status: "SUPERSEDED", respondedAt: new Date() } });
    const note = sealField(text(input.message, 1000));
    const proposal = await tx.sessionProposal.create({
      data: {
        enquiryId: enquiry.id,
        proposedStart: new Date(start),
        durationMinutes: duration,
        timeZone: input.timeZone,
        sessionType: text(input.sessionType, 20) || appointment?.sessionType || "VIDEO",
        sessionFee: fee,
        currency,
        proposedBy: side === "MEMBER" ? "USER" : "PRACTITIONER",
        practitionerMessage: side === "PRACTITIONER" ? note : null,
        userResponseMessage: side === "MEMBER" ? note : null,
        expiresAt,
      },
    });
    const updated = await tx.marketplaceEnquiry.update({
      where: { id: enquiry.id },
      data: { status: side === "MEMBER" ? "RESCHEDULE_REQUESTED" : "TIME_PROPOSED", expiresAt: null, closedAt: null },
    });
    await addEvent(tx, enquiry.id, userId, "PROPOSED", new Date(start).toISOString());
    await notify(tx, otherParty(enquiry, side),
      side === "MEMBER" || appointment ? "RESCHEDULE_REQUESTED" : "NEW_TIME_PROPOSED",
      appointment ? "Reschedule requested" : "Another time suggested",
      appointment ? "A new time was suggested. Your current booking stays until you accept." : "Another session time was suggested. Respond before it expires.",
      enquiry.id);
    return { proposal, enquiry: updated };
  });
}

export async function declineProposal(userId: string, reference: string, proposalId: string, reason?: unknown) {
  return withBooking(userId, reference, async (tx, enquiry, side) => {
    const proposal = enquiry.proposals.find((item) => item.id === proposalId);
    if (!proposal || proposal.proposedBy !== (side === "MEMBER" ? "PRACTITIONER" : "USER")) {
      throw new PlatformError(404, "PROPOSAL_NOT_ACTIVE", "Active proposal not found.");
    }
    const note = sealField(text(reason, 1000));
    const declined = await tx.sessionProposal.update({
      where: { id: proposal.id },
      data: {
        status: "DECLINED",
        respondedAt: new Date(),
        ...(side === "MEMBER" ? { userResponseMessage: note } : { practitionerMessage: note }),
      },
    });
    const keep = enquiry.appointment?.status === "CONFIRMED";
    const updated = await tx.marketplaceEnquiry.update({
      where: { id: enquiry.id },
      data: keep
        ? { status: "CONFIRMED", closedAt: null }
        : {
          status: side === "MEMBER" ? "CLOSED" : "DECLINED",
          closedReason: side === "MEMBER" ? "CANCELLED" : "DECLINED",
          declinedReason: side === "PRACTITIONER" ? note : undefined,
          expiresAt: null,
          closedAt: new Date(),
        },
    });
    if (!keep && enquiry.payment) await refundPayment(tx, enquiry.payment.id, { actorId: userId });
    await addEvent(tx, enquiry.id, userId, "PROPOSAL_DECLINED");
    await notify(tx, otherParty(enquiry, side), "PROPOSAL_DECLINED", "Suggested time declined",
      keep ? "The new time was declined. The existing session remains scheduled." : "The suggested time was declined and the request is closed.", enquiry.id);
    return { proposal: declined, enquiry: updated, kept: keep };
  });
}

export async function declineRequest(userId: string, reference: string, reason?: unknown) {
  return withBooking(userId, reference, async (tx, enquiry, side) => {
    if (side !== "PRACTITIONER") throw new PlatformError(403, "FORBIDDEN", "Only the practitioner can decline a request.");
    if (enquiry.appointment) throw new PlatformError(409, "ALREADY_CONFIRMED", "A confirmed appointment cannot be declined as an enquiry.");
    if (["DECLINED", "CLOSED", "CONFIRMED"].includes(enquiry.status)) {
      throw new PlatformError(409, "REQUEST_CLOSED", "This enquiry can no longer be declined.");
    }
    await tx.sessionProposal.updateMany({ where: { enquiryId: enquiry.id, status: "PENDING" }, data: { status: "SUPERSEDED", respondedAt: new Date() } });
    const updated = await tx.marketplaceEnquiry.update({
      where: { id: enquiry.id },
      data: { status: "DECLINED", closedReason: "DECLINED", declinedReason: sealField(text(reason, 1000)), expiresAt: null, closedAt: new Date() },
    });
    if (enquiry.payment) await refundPayment(tx, enquiry.payment.id, { actorId: userId });
    await addEvent(tx, enquiry.id, userId, "DECLINED");
    await notify(tx, enquiry.userId, "ENQUIRY_DECLINED", "Request declined", "The practitioner was unable to accept your session request.", enquiry.id);
    return updated;
  });
}

export async function cancelBooking(userId: string, reference: string) {
  return withBooking(userId, reference, async (tx, enquiry, side) => {
    const appointment = enquiry.appointment;
    if (appointment) {
      if (appointment.status !== "CONFIRMED") throw new PlatformError(409, "SESSION_NOT_CONFIRMED", "Only a confirmed session can be cancelled.");
      if (appointment.scheduledStart.getTime() <= Date.now()) {
        throw new PlatformError(409, "SESSION_STARTED", "A session cannot be cancelled after its start time.");
      }
      await tx.appointment.update({ where: { id: appointment.id }, data: { status: "CANCELLED", cancelledAt: new Date() } });
      if (enquiry.payment?.status === "HELD") {
        const percent = cancellationRefundPercent(enquiry.payment, appointment.scheduledStart, side === "PRACTITIONER");
        await settleCancellation(tx, enquiry.payment.id, percent, userId);
      }
    } else {
      if (side !== "MEMBER") throw new PlatformError(409, "USE_DECLINE", "Decline the request instead.");
      if (["DECLINED", "CLOSED"].includes(enquiry.status)) throw new PlatformError(409, "REQUEST_CLOSED", "This request is already closed.");
      if (enquiry.payment) await refundPayment(tx, enquiry.payment.id, { actorId: userId });
    }
    await tx.sessionProposal.updateMany({ where: { enquiryId: enquiry.id, status: "PENDING" }, data: { status: "SUPERSEDED", respondedAt: new Date() } });
    await tx.marketplaceEnquiry.update({ where: { id: enquiry.id }, data: { status: "CLOSED", closedReason: "CANCELLED", expiresAt: null, closedAt: new Date() } });
    await addEvent(tx, enquiry.id, userId, "CANCELLED");
    await notify(tx, otherParty(enquiry, side), "SESSION_CANCELLED", appointment ? "Session cancelled" : "Request cancelled",
      appointment ? "A scheduled session was cancelled." : "A session request was withdrawn.", enquiry.id);
  });
}

export async function raiseDispute(userId: string, reference: string, reason: unknown) {
  const detail = text(reason, 500);
  if (!detail) throw new PlatformError(422, "REASON_REQUIRED", "Describe what went wrong.");
  return withBooking(userId, reference, async (tx, enquiry, side) => {
    const payment = enquiry.payment;
    const open = payment && !payment.disputedAt && (payment.status === "HELD"
      || (payment.status === "RELEASED" && payment.destination === "EARNINGS" && payment.availableAt?.getTime() > Date.now()));
    if (side !== "MEMBER" || !open) throw new PlatformError(409, "DISPUTE_NOT_AVAILABLE", "This payment can no longer be disputed.");
    if (!enquiry.appointment || enquiry.appointment.scheduledStart.getTime() > Date.now()) {
      throw new PlatformError(409, "DISPUTE_NOT_AVAILABLE", "A problem can be reported once the session time has started.");
    }
    await tx.marketplacePayment.update({ where: { id: payment.id }, data: { disputedAt: new Date(), disputeReason: sealField(detail) } });
    await addEvent(tx, enquiry.id, userId, "DISPUTED");
    await notify(tx, enquiry.practitioner.userId, "SESSION_PAYMENT", "Payment under review", "The member reported a problem with a session payment.", enquiry.id);
    await notifyAdmins(tx, "SESSION_PAYMENT", "Payment disputed", "A member reported a problem with a session payment.", "ADMIN_PAYMENT", payment.id);
  });
}

export async function expireOne(enquiryId: string) {
  const due = await prisma.marketplaceEnquiry.findUnique({ where: { id: enquiryId }, include: actionInclude });
  if (!due || !isOverdue(due)) return false;
  return serializable(async (tx) => {
    await lockPractitioner(tx, due.practitionerId);
    const enquiry = await tx.marketplaceEnquiry.findUniqueOrThrow({ where: { id: enquiryId }, include: actionInclude });
    if (!isOverdue(enquiry)) return false;
    await tx.sessionProposal.updateMany({
      where: { enquiryId, status: "PENDING", expiresAt: { lte: new Date() } },
      data: { status: "EXPIRED", respondedAt: new Date() },
    });
    const keep = enquiry.appointment?.status === "CONFIRMED";
    await tx.marketplaceEnquiry.update({
      where: { id: enquiryId },
      data: keep
        ? { status: "CONFIRMED", expiresAt: null }
        : { status: "CLOSED", closedReason: "EXPIRED", expiresAt: null, closedAt: new Date() },
    });
    if (!keep && enquiry.payment) await refundPayment(tx, enquiry.payment.id);
    await addEvent(tx, enquiryId, null, "EXPIRED");
    const message = keep ? "A suggested new time expired. The original session remains scheduled." : "A session request expired without a reply.";
    for (const userId of [enquiry.userId, enquiry.practitioner.userId]) {
      await notify(tx, userId, "REQUEST_EXPIRED", keep ? "Suggested time expired" : "Request expired", message, enquiryId);
    }
    return true;
  });
}

const CONFIRM_WINDOW_MS = CONFIRM_WINDOW_HOURS * HOUR;

async function askMemberToConfirm(tx: Tx, userId: string, enquiryId: string) {
  await notify(tx, userId, "SESSION_PAYMENT", "Do you confirm the session?",
    `Please confirm that your session took place. If you do nothing, it is confirmed automatically after ${CONFIRM_WINDOW_HOURS} hours unless you report a problem.`, enquiryId);
}

export async function recordCallEnd(tx: Tx, appointmentId: string, startedAt: Date, endedAt: Date, actorId: string | null) {
  const current = await tx.appointment.findUniqueOrThrow({ where: { id: appointmentId } });
  const callTimes = { callStartedAt: startedAt, callEndedAt: endedAt };
  if (!current.userJoinedAt || !current.practitionerJoinedAt) {
    return tx.appointment.update({ where: { id: appointmentId }, data: callTimes });
  }
  const updated = await tx.appointment.update({
    where: { id: appointmentId },
    data: { ...callTimes, status: "COMPLETED", completedAt: endedAt, confirmationDueAt: new Date(endedAt.getTime() + CONFIRM_WINDOW_MS) },
  });
  await addEvent(tx, updated.enquiryId, actorId, "COMPLETED");
  await askMemberToConfirm(tx, updated.userId, updated.enquiryId);
  return updated;
}

export async function completeSession(appointmentId: string) {
  return serializable(async (tx) => {
    const appointment = await tx.appointment.findUnique({ where: { id: appointmentId } });
    if (!appointment || appointment.status !== "CONFIRMED" || !appointment.userJoinedAt || !appointment.practitionerJoinedAt) return false;
    const endedAt = appointment.callEndedAt || appointment.scheduledEnd;
    await tx.appointment.update({
      where: { id: appointmentId },
      data: { status: "COMPLETED", completedAt: endedAt, callEndedAt: endedAt, confirmationDueAt: new Date(endedAt.getTime() + CONFIRM_WINDOW_MS) },
    });
    await addEvent(tx, appointment.enquiryId, null, "COMPLETED");
    await askMemberToConfirm(tx, appointment.userId, appointment.enquiryId);
    return true;
  });
}

async function settleConfirmed(tx: Tx, appointmentId: string, by: "MEMBER" | "AUTO", actorId: string | null) {
  const appointment = await tx.appointment.findUniqueOrThrow({ where: { id: appointmentId }, include: { enquiry: { include: { payment: true } } } });
  if (appointment.status !== "COMPLETED" || appointment.confirmedAt) return false;
  const payment = appointment.enquiry.payment;
  if (payment?.disputedAt) return false;
  await tx.appointment.update({ where: { id: appointmentId }, data: { confirmedAt: new Date(), confirmedBy: by } });
  await addEvent(tx, appointment.enquiryId, actorId, by === "MEMBER" ? "SESSION_CONFIRMED" : "AUTO_CONFIRMED");
  if (payment) await releasePayment(tx, payment.id, { actorId: actorId || undefined });
  return true;
}

export async function confirmSession(userId: string, reference: string) {
  return withBooking(userId, reference, async (tx, enquiry, side) => {
    if (side !== "MEMBER") throw new PlatformError(403, "MEMBER_ONLY", "Only the member can confirm a session.");
    const appointment = enquiry.appointment;
    if (!appointment) throw new PlatformError(409, "NO_SESSION", "There is no scheduled session to confirm.");
    if (appointment.confirmedAt) return { confirmed: true, duplicate: true };
    if (appointment.status !== "COMPLETED") {
      throw new PlatformError(409, "SESSION_NOT_FINISHED", "You can confirm once the session has taken place.");
    }
    if (enquiry.payment?.disputedAt) {
      throw new PlatformError(409, "PAYMENT_DISPUTED", "This session is under review, so it cannot be confirmed right now.");
    }
    await settleConfirmed(tx, appointment.id, "MEMBER", userId);
    return { confirmed: true, duplicate: false };
  });
}

async function autoConfirm(appointmentId: string) {
  return serializable(async (tx) => {
    const appointment = await tx.appointment.findUnique({ where: { id: appointmentId } });
    if (!appointment || appointment.confirmedAt || appointment.status !== "COMPLETED") return false;
    if (!appointment.confirmationDueAt || appointment.confirmationDueAt.getTime() > Date.now()) return false;
    return settleConfirmed(tx, appointmentId, "AUTO", null);
  });
}

async function markMissed(appointmentId: string) {
  return serializable(async (tx) => {
    const appointment = await tx.appointment.findUnique({ where: { id: appointmentId }, include: { enquiry: { include: { payment: true } } } });
    if (!appointment || appointment.status !== "CONFIRMED") return false;
    if (appointment.userJoinedAt && appointment.practitionerJoinedAt) return false;
    const memberAbsent = !appointment.userJoinedAt;
    const practitionerAbsent = !appointment.practitionerJoinedAt;
    await tx.appointment.update({ where: { id: appointmentId }, data: { status: "NO_SHOW", callEndedAt: appointment.callEndedAt || appointment.scheduledEnd } });
    const detail = memberAbsent && practitionerAbsent ? "NEITHER" : memberAbsent ? "MEMBER" : "PRACTITIONER";
    await addEvent(tx, appointment.enquiryId, null, "NO_SHOW", detail);
    const payment = appointment.enquiry.payment;
    let outcome = "No payment was taken for this session.";
    if (payment?.status === "HELD") {
      if (memberAbsent && !practitionerAbsent) {
        const percent = cancellationRefundPercent(payment, appointment.scheduledStart, false);
        await settleCancellation(tx, payment.id, percent);
        outcome = percent >= 100 ? "The held tokens were returned." : `${percent}% of the held tokens were returned under the late-cancellation rules.`;
      } else {
        await refundPayment(tx, payment.id);
        outcome = "The held tokens were returned in full.";
      }
    }
    const reason = memberAbsent && practitionerAbsent ? "Neither person joined the session."
      : memberAbsent ? "The member did not join the session." : "The practitioner did not join the session.";
    const practitioner = await tx.practitionerProfile.findUniqueOrThrow({ where: { id: appointment.practitionerId }, select: { userId: true } });
    for (const userId of [appointment.userId, practitioner.userId]) {
      await notify(tx, userId, "SESSION_CANCELLED", "Session marked as missed", `${reason} ${outcome}`, appointment.enquiryId);
    }
    return true;
  });
}

export async function sweep(userId?: string, limit = 25) {
  const now = new Date();
  const mine: Prisma.MarketplaceEnquiryWhereInput = userId ? { OR: [{ userId }, { practitioner: { userId } }] } : {};
  const cutoff = new Date(now.getTime() - JOIN_LATE_MINUTES * MINUTE);
  const [requests, finished, missed, awaiting] = await Promise.all([
    prisma.marketplaceEnquiry.findMany({
      where: {
        AND: [mine, { OR: [{ status: "PENDING", expiresAt: { lte: now } }, { proposals: { some: { status: "PENDING", expiresAt: { lte: now } } } }] }],
      },
      select: { id: true },
      take: limit,
    }),
    prisma.appointment.findMany({
      where: { status: "CONFIRMED", scheduledEnd: { lt: cutoff }, userJoinedAt: { not: null }, practitionerJoinedAt: { not: null }, enquiry: mine },
      select: { id: true },
      take: limit,
    }),
    prisma.appointment.findMany({
      where: { status: "CONFIRMED", scheduledEnd: { lt: cutoff }, OR: [{ userJoinedAt: null }, { practitionerJoinedAt: null }], enquiry: mine },
      select: { id: true },
      take: limit,
    }),
    prisma.appointment.findMany({
      where: { status: "COMPLETED", confirmedAt: null, confirmationDueAt: { lte: now }, enquiry: mine },
      select: { id: true },
      take: limit,
    }),
  ]);
  let expired = 0;
  let completed = 0;
  let missedCount = 0;
  let confirmed = 0;
  for (const item of requests) if (await expireOne(item.id)) expired += 1;
  for (const item of finished) if (await completeSession(item.id)) completed += 1;
  for (const item of missed) if (await markMissed(item.id)) missedCount += 1;
  for (const item of awaiting) if (await autoConfirm(item.id)) confirmed += 1;
  return { expired, completed, missed: missedCount, confirmed };
}

export const sweepQuietly = (userId?: string) =>
  sweep(userId).catch((error) => console.error("Booking sweep failed:", error));
