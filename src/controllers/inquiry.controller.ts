import { Prisma } from "@prisma/client";
import { AuthRequest } from "../middleware/auth.middleware";
import {
  FREE_INTRO_MINUTES,
  JOIN_EARLY_MINUTES,
  JOIN_LATE_MINUTES,
  PlatformError,
  TOKEN_PRICE_INR,
  cancellationRefundPercent,
  paySession,
  prisma,
} from "../services/platform.service";
import {
  acceptBooking,
  cancelBooking,
  declineProposal,
  declineRequest,
  proposalTokens,
  proposeTime,
  raiseDispute,
  confirmSession,
  sweepQuietly,
} from "../services/booking.service";
import { messageContext, openFields, openMessage, sealMessage } from "../utils/messageCrypto";
import { handled } from "../utils/handled";
import { isOnline, markSeen } from "../services/presence.service";
import type { Response } from "express";

const MAX_MESSAGE_LENGTH = 4000;
const MESSAGES_PER_MINUTE = 30;

const include = {
  user: { select: { id: true, fullName: true } },
  practitioner: {
    select: {
      id: true,
      slug: true,
      userId: true,
      professionalTitle: true,
      practitionerType: true,
      profileImageUrl: true,
      user: { select: { fullName: true, avatarMode: true, avatarId: true } },
    },
  },
  proposals: { orderBy: { createdAt: "desc" as const } },
  appointment: true,
  payment: true,
  events: { orderBy: { createdAt: "asc" as const } },
} satisfies Prisma.MarketplaceEnquiryInclude;

type Enquiry = Prisma.MarketplaceEnquiryGetPayload<{ include: typeof include }>;

function currentUser(req: AuthRequest) {
  const userId = req.user?.userId;
  if (!userId) throw new PlatformError(401, "UNAUTHORIZED", "Please sign in.");
  return userId;
}

const participantWhere = (userId: string): Prisma.MarketplaceEnquiryWhereInput => ({
  OR: [{ userId }, { practitioner: { userId } }],
});

async function findThread(userId: string, id: string) {
  const enquiry = await prisma.marketplaceEnquiry.findFirst({
    where: { AND: [participantWhere(userId), { OR: [{ id }, { appointment: { is: { id } } }] }] },
    include,
  });
  if (!enquiry) throw new PlatformError(404, "INQUIRY_NOT_FOUND", "Inquiry not found.");
  return enquiry;
}

function displayStatus(enquiry: Enquiry) {
  const state = enquiry.appointment?.status;
  if (state && state !== "CONFIRMED") return state;
  if (enquiry.status === "CLOSED" && enquiry.closedReason) return enquiry.closedReason;
  return enquiry.status;
}

function presentPayment(enquiry: Enquiry, sent: boolean) {
  const payment = enquiry.payment;
  if (!payment) return null;
  const appointment = enquiry.appointment;
  const now = Date.now();
  const cancellable = payment.status === "HELD" && (!appointment || (appointment.status === "CONFIRMED" && appointment.scheduledStart.getTime() > now));
  const refundPercent = !cancellable ? null
    : appointment ? cancellationRefundPercent(payment, appointment.scheduledStart, !sent) : 100;
  const started = Boolean(appointment && appointment.scheduledStart.getTime() <= now);
  const disputeOpen = !payment.disputedAt && (payment.status === "HELD"
    || (payment.status === "RELEASED" && payment.destination === "EARNINGS" && payment.availableAt?.getTime() > now));
  return {
    status: payment.status,
    tokens: payment.amount,
    amountInr: payment.amount.mul(payment.tokenRateInr),
    refundedTokens: payment.refundedAmount,
    feePercent: payment.feePercent,
    platformAmount: sent ? null : payment.platformAmount,
    providerAmount: sent ? null : payment.providerAmount,
    freeCancellationHours: payment.freeCancellationHours,
    lateRefundPercent: payment.lateRefundPercent,
    cancelRefundPercent: refundPercent,
    disputed: Boolean(payment.disputedAt),
    canDispute: sent && started && disputeOpen,
    availableAt: sent ? null : payment.availableAt,
  };
}

function present(enquiry: Enquiry, userId: string, unreadMessages: number) {
  const direction = enquiry.userId === userId ? "SENT" : "RECEIVED";
  const sender = { id: enquiry.user.id, name: enquiry.user.fullName || "Member" };
  const recipient = {
    id: enquiry.practitioner.userId,
    name: enquiry.practitioner.user.fullName || "Practitioner",
    title: enquiry.practitioner.professionalTitle || enquiry.practitioner.practitionerType,
    slug: enquiry.practitioner.slug,
    profileId: enquiry.practitioner.id,
    profileImageUrl: enquiry.practitioner.profileImageUrl,
    user: { avatarMode: enquiry.practitioner.user.avatarMode, avatarId: enquiry.practitioner.user.avatarId },
  };
  const appointment = enquiry.appointment;
  const payment = enquiry.payment;
  const joinable = appointment?.status === "CONFIRMED";
  const opensAt = joinable ? new Date(appointment.scheduledStart.getTime() - JOIN_EARLY_MINUTES * 60000) : null;
  const closesAt = joinable ? new Date(appointment.scheduledEnd.getTime() + JOIN_LATE_MINUTES * 60000) : null;
  const pending = enquiry.proposals.find((item) => item.status === "PENDING");
  const waitingOn = enquiry.status === "PENDING" || enquiry.status === "RESCHEDULE_REQUESTED" ? "PRACTITIONER"
    : enquiry.status === "TIME_PROPOSED" ? "MEMBER" : null;
  const names: Record<string, string> = { [sender.id]: sender.name, [recipient.id]: recipient.name };
  const heldTokens = payment?.status === "HELD" ? payment.amount : null;

  return openFields({
    id: enquiry.id,
    direction,
    status: enquiry.status,
    displayStatus: displayStatus(enquiry),
    waitingOn,
    needsMyResponse: waitingOn === (direction === "SENT" ? "MEMBER" : "PRACTITIONER"),
    expiresAt: enquiry.status === "PENDING" ? enquiry.expiresAt : pending?.expiresAt || null,
    sender,
    recipient,
    supportTopic: enquiry.supportTopic,
    message: enquiry.message,
    declinedReason: enquiry.declinedReason,
    freeIntro: enquiry.freeIntro,
    bookingFlow: enquiry.bookingFlow,
    serviceId: enquiry.serviceId,
    serviceName: enquiry.serviceName,
    quotedTokens: enquiry.quotedTokens,
    tokenPriceInr: TOKEN_PRICE_INR,
    requestedStart: enquiry.requestedStart,
    requestedEnd: enquiry.requestedEnd,
    timeZone: enquiry.timeZone,
    preferredLanguage: enquiry.preferredLanguage,
    createdAt: enquiry.createdAt,
    updatedAt: enquiry.updatedAt,
    unreadMessages,
    proposals: enquiry.proposals.map((item) => {
      const priced = item.sessionFee === null && heldTokens ? heldTokens : proposalTokens(enquiry, item);
      const consentNeeded = item.status === "PENDING" && Boolean(heldTokens || (enquiry.bookingFlow && !appointment));
      return { ...item, tokens: priced, heldTokens: consentNeeded ? heldTokens || 0 : null, priceChanged: consentNeeded && !priced.eq(heldTokens || 0) };
    }),
    payment: presentPayment(enquiry, direction === "SENT"),
    timeline: enquiry.events.map((item) => ({
      id: item.id,
      type: item.type,
      detail: item.type === "PROPOSED" ? item.detail : null,
      actor: !item.actorId ? "System" : item.actorId === userId ? "You" : names[item.actorId] || "Admin",
      createdAt: item.createdAt,
    })),
    appointment: appointment && {
      id: appointment.id,
      status: appointment.status,
      scheduledStart: appointment.scheduledStart,
      scheduledEnd: appointment.scheduledEnd,
      timeZone: appointment.timeZone,
      sessionType: appointment.sessionType,
      sessionFee: appointment.sessionFee,
      currency: appointment.currency,
      isFreeIntro: appointment.isFreeIntro,
      paymentRequired: appointment.paymentRequired,
      tokenPrice: appointment.tokenPrice,
      paymentStatus: payment?.status || null,
      paid: Boolean(payment && payment.status !== "REFUNDED"),
      confirmation: {
        confirmedAt: appointment.confirmedAt,
        confirmedBy: appointment.confirmedBy,
        dueAt: appointment.confirmationDueAt,
        canConfirm: direction === "SENT" && appointment.status === "COMPLETED" && !appointment.confirmedAt && !payment?.disputedAt,
      },
      callPath: `/marketplace/appointments/${appointment.id}/join`,
      joinOpensAt: opensAt,
      joinClosesAt: closesAt,
    },
  });
}

async function unreadByEnquiry(userId: string, enquiryIds: string[]) {
  const rows = await prisma.sessionMessage.groupBy({
    by: ["enquiryId"],
    where: { enquiryId: { in: enquiryIds }, senderId: { not: userId }, readAt: null },
    _count: { _all: true },
  });
  return new Map(rows.map((row) => [row.enquiryId, row._count._all]));
}

export const listInquiries = handled(async (req, res) => {
  const userId = currentUser(req);
  await sweepQuietly(userId);
  const box = req.query.box === "received" ? "received" : "sent";
  const where: Prisma.MarketplaceEnquiryWhereInput =
    box === "sent" ? { userId } : { practitioner: { userId } };
  const page = Math.max(1, Math.floor(Number(req.query.page) || 1));
  const limit = 20;
  const [enquiries, total, counts] = await Promise.all([
    prisma.marketplaceEnquiry.findMany({ where, include, orderBy: { updatedAt: "desc" }, skip: (page - 1) * limit, take: limit }),
    prisma.marketplaceEnquiry.count({ where }),
    Promise.all([
      prisma.marketplaceEnquiry.count({ where: { userId } }),
      prisma.marketplaceEnquiry.count({ where: { practitioner: { userId } } }),
    ]),
  ]);
  const unread = await unreadByEnquiry(userId, enquiries.map((item) => item.id));
  res.json({
    box,
    inquiries: enquiries.map((item) => present(item, userId, unread.get(item.id) || 0)),
    counts: { sent: counts[0], received: counts[1] },
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  });
});

export const getInquiry = handled(async (req, res) => {
  const userId = currentUser(req);
  await sweepQuietly(userId);
  const enquiry = await findThread(userId, String(req.params.inquiryId));
  const unread = await unreadByEnquiry(userId, [enquiry.id]);
  res.json({ inquiry: present(enquiry, userId, unread.get(enquiry.id) || 0), freeIntroMinutes: FREE_INTRO_MINUTES });
});

export const listMessages = handled(async (req, res) => {
  const userId = currentUser(req);
  const enquiry = await findThread(userId, String(req.params.inquiryId));
  await prisma.sessionMessage.updateMany({
    where: { enquiryId: enquiry.id, senderId: { not: userId }, readAt: null },
    data: { readAt: new Date() },
  });
  await prisma.notification.updateMany({
    where: { userId, type: "NEW_MESSAGE", entityId: enquiry.id, isRead: false },
    data: { isRead: true, readAt: new Date() },
  });
  const rows = await prisma.sessionMessage.findMany({
    where: { enquiryId: enquiry.id },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  const therapistId = enquiry.practitioner.userId;
  if (userId === therapistId) await markSeen(userId);
  res.setHeader("Cache-Control", "no-store");
  res.json({
    therapistOnline: userId === therapistId ? null : await isOnline(therapistId),
    messages: rows.reverse().map((row) => ({
      id: row.id,
      mine: row.senderId === userId,
      body: openMessage(row.body, messageContext(row.enquiryId, row.senderId)),
      createdAt: row.createdAt,
      readAt: row.readAt,
    })),
  });
});

export const sendMessage = handled(async (req, res) => {
  const userId = currentUser(req);
  const enquiry = await findThread(userId, String(req.params.inquiryId));
  const body = typeof req.body?.body === "string" ? req.body.body.trim() : "";
  if (!body) throw new PlatformError(422, "EMPTY_MESSAGE", "Type a message first.");
  if (body.length > MAX_MESSAGE_LENGTH) {
    throw new PlatformError(422, "MESSAGE_TOO_LONG", `Messages can be up to ${MAX_MESSAGE_LENGTH} characters.`);
  }
  if (enquiry.status === "DECLINED" || enquiry.status === "CLOSED") {
    throw new PlatformError(409, "INQUIRY_CLOSED", "This inquiry is closed, so new messages cannot be sent.");
  }
  const recent = await prisma.sessionMessage.count({
    where: { senderId: userId, createdAt: { gt: new Date(Date.now() - 60000) } },
  });
  if (recent >= MESSAGES_PER_MINUTE) {
    throw new PlatformError(429, "TOO_MANY_MESSAGES", "You are sending messages too quickly. Please wait a minute.");
  }

  const recipientId = enquiry.userId === userId ? enquiry.practitioner.userId : enquiry.userId;
  const senderName = (enquiry.userId === userId ? enquiry.user.fullName : enquiry.practitioner.user.fullName) || "Someone";
  const sealed = sealMessage(body, messageContext(enquiry.id, userId));

  const message = await prisma.$transaction(async (tx) => {
    const created = await tx.sessionMessage.create({ data: { enquiryId: enquiry.id, senderId: userId, body: sealed } });
    const pending = await tx.notification.findFirst({
      where: { userId: recipientId, type: "NEW_MESSAGE", entityId: enquiry.id, isRead: false },
      select: { id: true },
    });
    if (pending) {
      await tx.notification.update({ where: { id: pending.id }, data: { createdAt: new Date() } });
    } else {
      await tx.notification.create({
        data: {
          userId: recipientId,
          type: "NEW_MESSAGE",
          title: "New message",
          message: `${senderName} sent you a message.`,
          entityType: "MARKETPLACE_MESSAGE",
          entityId: enquiry.id,
        },
      });
    }
    await tx.marketplaceEnquiry.update({ where: { id: enquiry.id }, data: { updatedAt: new Date() } });
    return created;
  });

  res.status(201).json({ message: { id: message.id, mine: true, body, createdAt: message.createdAt, readAt: null } });
});

async function respond(req: AuthRequest, res: Response, action: (userId: string, id: string) => Promise<unknown>) {
  const userId = currentUser(req);
  const enquiry = await findThread(userId, String(req.params.inquiryId));
  await action(userId, enquiry.id);
  res.json({ inquiry: present(await findThread(userId, enquiry.id), userId, 0) });
}

export const payInquirySession = handled(async (req, res) => {
  await respond(req, res, async (userId, id) => {
    const enquiry = await findThread(userId, id);
    if (!enquiry.appointment) throw new PlatformError(409, "SESSION_NOT_CONFIRMED", "There is no confirmed session to pay for.");
    await paySession(userId, enquiry.appointment.id);
  });
});

export const acceptInquiry = handled(async (req, res) => {
  await respond(req, res, (userId, id) => acceptBooking(userId, id, { proposalId: req.body?.proposalId, expectedTokens: req.body?.expectedTokens }));
});

export const proposeInquiryTime = handled(async (req, res) => {
  await respond(req, res, (userId, id) => proposeTime(userId, id, req.body));
});

export const declineInquiryProposal = handled(async (req, res) => {
  await respond(req, res, (userId, id) => declineProposal(userId, id, String(req.params.proposalId), req.body?.reason));
});

export const declineInquiry = handled(async (req, res) => {
  await respond(req, res, (userId, id) => declineRequest(userId, id, req.body?.reason));
});

export const cancelInquirySession = handled(async (req, res) => {
  await respond(req, res, (userId, id) => cancelBooking(userId, id));
});

export const confirmInquirySession = handled(async (req, res) => {
  await respond(req, res, (userId, id) => confirmSession(userId, id));
});

export const disputeInquiry = handled(async (req, res) => {
  await respond(req, res, (userId, id) => raiseDispute(userId, id, req.body?.reason));
});
