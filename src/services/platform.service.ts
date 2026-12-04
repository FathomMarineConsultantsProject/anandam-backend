import { Prisma, PrismaClient } from "@prisma/client";
import { creditTokensInTransaction, debitTokensInTransaction } from "./token.service";

export const prisma = new PrismaClient();
type Tx = Prisma.TransactionClient;

export const JOIN_EARLY_MINUTES = 10;
export const JOIN_LATE_MINUTES = 15;
export const FREE_INTRO_MINUTES = 15;
export const FREE_INTRO_SCOPES = ["ACCOUNT", "PRACTITIONER"] as const;

export class PlatformError extends Error {
  constructor(public statusCode: number, public code: string, message: string) {
    super(message);
    this.name = "PlatformError";
  }
}

const configuredTokenPrice = Number(process.env.TOKEN_PRICE_INR ?? 100);
export const TOKEN_PRICE_INR =
  Number.isFinite(configuredTokenPrice) && configuredTokenPrice > 0 ? configuredTokenPrice : 100;

export async function serializable<T>(run: (tx: Tx) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await prisma.$transaction(run, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        maxWait: 5000,
        timeout: 15000,
      });
    } catch (error) {
      const conflict = error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034";
      if (!conflict) throw error;
      if (attempt >= 2) throw new PlatformError(409, "CONCURRENT_UPDATE", "Please try that again.");
    }
  }
}

export async function getPlatformSettings(tx: Tx = prisma) {
  const saved = await tx.platformSetting.findUnique({ where: { id: "default" } });
  return {
    platformFeePercent: saved ? Number(saved.platformFeePercent) : 0,
    freeIntroEnabled: saved ? saved.freeIntroEnabled : true,
    freeIntroScope: saved?.freeIntroScope === "PRACTITIONER" ? "PRACTITIONER" : "ACCOUNT",
  };
}

export function splitAmount(amount: Prisma.Decimal.Value, feePercent: Prisma.Decimal.Value, places = 6) {
  const total = new Prisma.Decimal(amount).toDecimalPlaces(places);
  const platform = total.mul(feePercent).div(100).toDecimalPlaces(places, Prisma.Decimal.ROUND_HALF_UP);
  return { total, platform, provider: total.minus(platform) };
}

export function sessionTokenPrice(fee: Prisma.Decimal.Value | null | undefined, currency: string | null | undefined) {
  if (fee === null || fee === undefined) return null;
  const value = new Prisma.Decimal(fee);
  if (value.lte(0) || (currency || "INR").toUpperCase() !== "INR") return null;
  return value.div(TOKEN_PRICE_INR).toDecimalPlaces(6);
}

export async function hasUsedFreeIntro(tx: Tx, userId: string, practitionerId?: string) {
  const { freeIntroScope } = await getPlatformSettings(tx);
  if (freeIntroScope === "PRACTITIONER" && !practitionerId) return false;
  const existing = await tx.marketplaceEnquiry.findFirst({
    where: {
      userId,
      freeIntro: true,
      status: { notIn: ["DECLINED", "CLOSED"] },
      OR: [{ appointment: { is: null } }, { appointment: { is: { status: { not: "CANCELLED" } } } }],
      ...(freeIntroScope === "PRACTITIONER" ? { practitionerId } : {}),
    },
    select: { id: true },
  });
  return Boolean(existing);
}

export async function applyBookingTerms(tx: Tx, appointmentId: string) {
  const appointment = await tx.appointment.findUniqueOrThrow({
    where: { id: appointmentId },
    include: { enquiry: { select: { freeIntro: true } }, payment: true },
  });

  if (appointment.enquiry.freeIntro) {
    return tx.appointment.update({
      where: { id: appointmentId },
      data: {
        isFreeIntro: true,
        sessionFee: 0,
        paymentRequired: false,
        tokenPrice: null,
        scheduledEnd: new Date(appointment.scheduledStart.getTime() + FREE_INTRO_MINUTES * 60000),
      },
    });
  }

  if (appointment.payment && appointment.payment.status !== "REFUNDED") {
    return tx.appointment.update({
      where: { id: appointmentId },
      data: { sessionFee: appointment.payment.amount.mul(TOKEN_PRICE_INR), currency: "INR" },
    });
  }

  const tokenPrice = sessionTokenPrice(appointment.sessionFee, appointment.currency);
  return tx.appointment.update({
    where: { id: appointmentId },
    data: { paymentRequired: tokenPrice !== null, tokenPrice },
  });
}

export async function paySession(userId: string, appointmentId: string) {
  return serializable(async (tx) => {
    const appointment = await tx.appointment.findFirst({
      where: { id: appointmentId, userId },
      include: { payment: true, practitioner: { select: { userId: true } } },
    });
    if (!appointment) throw new PlatformError(404, "APPOINTMENT_NOT_FOUND", "Session not found.");
    if (appointment.status !== "CONFIRMED") {
      throw new PlatformError(409, "SESSION_NOT_CONFIRMED", "Only a confirmed session can be paid for.");
    }
    if (!appointment.paymentRequired || !appointment.tokenPrice) {
      throw new PlatformError(409, "PAYMENT_NOT_REQUIRED", "This session does not need a token payment.");
    }
    if (appointment.payment && appointment.payment.status !== "REFUNDED") {
      throw new PlatformError(409, "ALREADY_PAID", "This session is already paid.");
    }

    const { platformFeePercent } = await getPlatformSettings(tx);
    const split = splitAmount(appointment.tokenPrice, platformFeePercent);

    await debitTokensInTransaction(tx, {
      userId,
      amount: split.total,
      featureKey: "MARKETPLACE_SESSION",
      referenceId: appointment.id,
      reason: "Session payment",
    });

    const data = {
      status: "HELD" as const,
      payerId: userId,
      providerUserId: appointment.practitioner.userId,
      amount: split.total,
      feePercent: platformFeePercent,
      platformAmount: split.platform,
      providerAmount: split.provider,
      releasedAt: null,
      refundedAt: null,
    };
    const payment = await tx.marketplacePayment.upsert({
      where: { appointmentId: appointment.id },
      update: data,
      create: { ...data, appointmentId: appointment.id },
    });

    await tx.notification.create({
      data: {
        userId: appointment.practitioner.userId,
        type: "SESSION_PAYMENT",
        title: "Session paid",
        message: "A session has been paid for. Your share is released when the session is completed.",
        entityType: "APPOINTMENT",
        entityId: appointment.id,
      },
    });
    return payment;
  });
}

export async function releasePayment(tx: Tx, paymentId: string) {
  const payment = await tx.marketplacePayment.findUnique({ where: { id: paymentId } });
  if (!payment || payment.status !== "HELD") return payment;

  if (payment.providerAmount.gt(0)) {
    await creditTokensInTransaction(tx, {
      userId: payment.providerUserId,
      amount: payment.providerAmount,
      featureKey: "MARKETPLACE_EARNING",
      referenceId: payment.id,
      reason: "Session earnings",
    });
  }
  return tx.marketplacePayment.update({
    where: { id: payment.id },
    data: { status: "RELEASED", releasedAt: new Date() },
  });
}

export async function refundPayment(tx: Tx, paymentId: string) {
  const payment = await tx.marketplacePayment.findUnique({ where: { id: paymentId } });
  if (!payment || payment.status !== "HELD") return payment;

  await creditTokensInTransaction(tx, {
    userId: payment.payerId,
    amount: payment.amount,
    featureKey: "MARKETPLACE_REFUND",
    referenceId: payment.id,
    reason: "Session refund",
    refund: true,
  });
  return tx.marketplacePayment.update({
    where: { id: payment.id },
    data: { status: "REFUNDED", refundedAt: new Date() },
  });
}
