import { Response } from "express";
import { Prisma } from "@prisma/client";
import { AuthRequest } from "../middleware/auth.middleware";
import {
  FREE_INTRO_MINUTES,
  JOIN_EARLY_MINUTES,
  JOIN_LATE_MINUTES,
  PlatformError,
  paySession,
  prisma,
  refundPayment,
  serializable,
} from "../services/platform.service";
import { messageContext, openFields, openMessage, sealMessage } from "../utils/messageCrypto";
import { handled } from "../utils/handled";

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
      user: { select: { fullName: true } },
    },
  },
  proposals: { orderBy: { createdAt: "desc" as const } },
  appointment: { include: { payment: true } },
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

function present(enquiry: Enquiry, userId: string, unreadMessages: number) {
  const direction = enquiry.userId === userId ? "SENT" : "RECEIVED";
  const sender = { id: enquiry.user.id, name: enquiry.user.fullName || "Member" };
  const recipient = {
    id: enquiry.practitioner.userId,
    name: enquiry.practitioner.user.fullName || "Practitioner",
    title: enquiry.practitioner.professionalTitle || enquiry.practitioner.practitionerType,
  };
  const appointment = enquiry.appointment;
  const joinable = appointment?.status === "CONFIRMED";
  const opensAt = joinable ? new Date(appointment.scheduledStart.getTime() - JOIN_EARLY_MINUTES * 60000) : null;
  const closesAt = joinable ? new Date(appointment.scheduledEnd.getTime() + JOIN_LATE_MINUTES * 60000) : null;
  const paid = Boolean(appointment?.payment && appointment.payment.status !== "REFUNDED");

  return openFields({
    id: enquiry.id,
    direction,
    status: enquiry.status,
    sender,
    recipient,
    supportTopic: enquiry.supportTopic,
    message: enquiry.message,
    declinedReason: enquiry.declinedReason,
    freeIntro: enquiry.freeIntro,
    requestedStart: enquiry.requestedStart,
    requestedEnd: enquiry.requestedEnd,
    timeZone: enquiry.timeZone,
    preferredLanguage: enquiry.preferredLanguage,
    createdAt: enquiry.createdAt,
    updatedAt: enquiry.updatedAt,
    unreadMessages,
    proposals: enquiry.proposals,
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
      paymentStatus: appointment.payment?.status || null,
      paid,
      payout:
        appointment.payment && direction === "RECEIVED"
          ? {
              total: appointment.payment.amount,
              feePercent: appointment.payment.feePercent,
              platformAmount: appointment.payment.platformAmount,
              providerAmount: appointment.payment.providerAmount,
            }
          : null,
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
  res.setHeader("Cache-Control", "no-store");
  res.json({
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

export const payInquirySession = handled(async (req, res) => {
  const userId = currentUser(req);
  const enquiry = await findThread(userId, String(req.params.inquiryId));
  if (!enquiry.appointment) throw new PlatformError(409, "SESSION_NOT_CONFIRMED", "There is no confirmed session to pay for.");
  await paySession(userId, enquiry.appointment.id);
  res.status(201).json({ inquiry: present(await findThread(userId, enquiry.id), userId, 0) });
});

export const cancelInquirySession = handled(async (req, res) => {
  const userId = currentUser(req);
  const enquiry = await findThread(userId, String(req.params.inquiryId));
  await serializable(async (tx) => {
    const appointment = await tx.appointment.findUnique({ where: { enquiryId: enquiry.id }, include: { payment: true } });
    if (!appointment || appointment.status !== "CONFIRMED") {
      throw new PlatformError(409, "SESSION_NOT_CONFIRMED", "Only a confirmed session can be cancelled.");
    }
    if (appointment.scheduledStart.getTime() <= Date.now()) {
      throw new PlatformError(409, "SESSION_STARTED", "A session cannot be cancelled after its start time.");
    }
    if (appointment.payment) await refundPayment(tx, appointment.payment.id);
    await tx.appointment.update({ where: { id: appointment.id }, data: { status: "CANCELLED", cancelledAt: new Date() } });
    await tx.sessionProposal.updateMany({
      where: { enquiryId: enquiry.id, status: "PENDING" },
      data: { status: "SUPERSEDED", respondedAt: new Date() },
    });
    await tx.marketplaceEnquiry.update({ where: { id: enquiry.id }, data: { status: "CLOSED", closedAt: new Date() } });
    await tx.notification.create({
      data: {
        userId: enquiry.userId === userId ? enquiry.practitioner.userId : enquiry.userId,
        type: "SESSION_CONFIRMED",
        title: "Session cancelled",
        message: "A scheduled session was cancelled. Any tokens held for it have been returned.",
        entityType: "MARKETPLACE_ENQUIRY",
        entityId: enquiry.id,
      },
    });
  });
  res.json({ inquiry: present(await findThread(userId, enquiry.id), userId, 0) });
});
