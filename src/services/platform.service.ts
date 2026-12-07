import { Prisma, PrismaClient } from "@prisma/client";
import { creditTokensInTransaction, debitTokensInTransaction } from "./token.service";
import { addEvent, ledger, notify } from "./records";

export const prisma = new PrismaClient();
export type Tx = Prisma.TransactionClient;

export const JOIN_EARLY_MINUTES = 10;
export const JOIN_LATE_MINUTES = 15;
export const FREE_INTRO_MINUTES = 15;
export const CONFIRM_WINDOW_HOURS = Math.max(1, Number(process.env.SESSION_CONFIRM_HOURS) || 24);
export const FREE_INTRO_SCOPES = ["ACCOUNT", "PRACTITIONER"] as const;

export class PlatformError extends Error {
  constructor(public statusCode: number, public code: string, message: string, public details?: Record<string, unknown>) {
    super(message);
    this.name = "PlatformError";
  }
}

const configuredTokenPrice = Number(process.env.TOKEN_PRICE_INR ?? 100);
export const TOKEN_PRICE_INR =
  Number.isFinite(configuredTokenPrice) && configuredTokenPrice > 0 ? configuredTokenPrice : 100;

const configuredFee = Number(process.env.DEFAULT_PLATFORM_FEE_PERCENT ?? (process.env.NODE_ENV === "production" ? 0 : 20));
export const DEFAULT_PLATFORM_FEE_PERCENT =
  Number.isFinite(configuredFee) && configuredFee >= 0 && configuredFee <= 100 ? configuredFee : 0;

function isWriteConflict(error: unknown) {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
  if (error.code === "P2034") return true;
  return error.code === "P2010" && /40001|40P01|could not serialize|deadlock/i.test(`${error.message} ${JSON.stringify(error.meta)}`);
}

export async function serializable<T>(run: (tx: Tx) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await prisma.$transaction(run, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        maxWait: 5000,
        timeout: 15000,
      });
    } catch (error) {
      if (!isWriteConflict(error)) throw error;
      if (attempt >= 5) throw new PlatformError(409, "CONCURRENT_UPDATE", "Please try that again.");
      await new Promise((resolve) => setTimeout(resolve, 20 + Math.random() * 60 * (attempt + 1)));
    }
  }
}

export async function getPlatformSettings(tx: Tx = prisma) {
  const saved = await tx.platformSetting.findUnique({ where: { id: "default" } });
  return {
    feeConfigured: Boolean(saved),
    platformFeePercent: saved ? Number(saved.platformFeePercent) : DEFAULT_PLATFORM_FEE_PERCENT,
    freeIntroEnabled: saved ? saved.freeIntroEnabled : true,
    freeIntroScope: saved?.freeIntroScope === "PRACTITIONER" ? "PRACTITIONER" : "ACCOUNT",
    confirmationHours: saved?.confirmationHours ?? 24,
    proposalHours: saved?.proposalHours ?? 24,
    freeCancellationHours: saved?.freeCancellationHours ?? 24,
    lateCancellationRefundPercent: saved ? Number(saved.lateCancellationRefundPercent) : 100,
    earningsClearanceHours: saved?.earningsClearanceHours ?? 72,
    minimumPayoutTokens: saved ? Number(saved.minimumPayoutTokens) : 1,
  };
}

export type PlatformSettings = Awaited<ReturnType<typeof getPlatformSettings>>;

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
  if (existing) return true;
  const earlierSession = await tx.appointment.findFirst({
    where: {
      userId,
      status: { not: "CANCELLED" },
      ...(freeIntroScope === "PRACTITIONER" ? { practitionerId } : {}),
    },
    select: { id: true },
  });
  return Boolean(earlierSession);
}

export async function applyBookingTerms(tx: Tx, appointmentId: string) {
  const appointment = await tx.appointment.findUniqueOrThrow({
    where: { id: appointmentId },
    include: { enquiry: { select: { freeIntro: true, payment: true } } },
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

  const payment = appointment.enquiry.payment;
  if (payment && payment.status !== "REFUNDED") {
    await tx.marketplacePayment.update({ where: { id: payment.id }, data: { appointmentId } });
    return tx.appointment.update({
      where: { id: appointmentId },
      data: { paymentRequired: true, tokenPrice: payment.amount, sessionFee: payment.amount.mul(payment.tokenRateInr), currency: "INR" },
    });
  }

  const tokenPrice = sessionTokenPrice(appointment.sessionFee, appointment.currency);
  return tx.appointment.update({
    where: { id: appointmentId },
    data: { paymentRequired: tokenPrice !== null, tokenPrice },
  });
}

type HoldInput = {
  enquiryId: string;
  appointmentId?: string | null;
  payerId: string;
  providerUserId: string;
  tokens: Prisma.Decimal.Value;
  settings: PlatformSettings;
};

export async function holdPayment(tx: Tx, input: HoldInput) {
  const existing = await tx.marketplacePayment.findUnique({ where: { enquiryId: input.enquiryId } });
  if (existing && existing.status !== "REFUNDED") throw new PlatformError(409, "ALREADY_PAID", "This session is already paid.");

  const split = splitAmount(input.tokens, input.settings.platformFeePercent);
  await debitTokensInTransaction(tx, {
    userId: input.payerId,
    amount: split.total,
    featureKey: "MARKETPLACE_SESSION",
    referenceId: input.enquiryId,
    reason: "Session payment held",
  });

  const data = {
    status: "HELD" as const,
    appointmentId: input.appointmentId || null,
    payerId: input.payerId,
    providerUserId: input.providerUserId,
    amount: split.total,
    feePercent: input.settings.platformFeePercent,
    platformAmount: split.platform,
    providerAmount: split.provider,
    tokenRateInr: TOKEN_PRICE_INR,
    refundedAmount: 0,
    destination: "EARNINGS",
    freeCancellationHours: input.settings.freeCancellationHours,
    lateRefundPercent: input.settings.lateCancellationRefundPercent,
    availableAt: null,
    releasedAt: null,
    refundedAt: null,
    disputedAt: null,
    disputeReason: null,
  };
  const payment = await tx.marketplacePayment.upsert({
    where: { enquiryId: input.enquiryId },
    update: data,
    create: { ...data, enquiryId: input.enquiryId },
  });
  await ledger(tx, { type: "HOLD", userId: input.payerId, paymentId: payment.id, actorId: input.payerId, tokens: split.total });
  await notify(tx, input.payerId, "SESSION_PAYMENT", "Payment held", `${split.total} tokens are held for your session request.`, input.enquiryId);
  return payment;
}

export async function adjustHeldPayment(tx: Tx, paymentId: string, tokens: Prisma.Decimal.Value, actorId: string) {
  const payment = await tx.marketplacePayment.findUniqueOrThrow({ where: { id: paymentId } });
  if (payment.status !== "HELD") throw new PlatformError(409, "PAYMENT_SETTLED", "This payment can no longer be changed.");
  const split = splitAmount(tokens, payment.feePercent);
  const difference = split.total.minus(payment.amount);
  if (difference.isZero()) return payment;
  const wallet = {
    userId: payment.payerId,
    amount: difference.abs(),
    featureKey: difference.gt(0) ? "MARKETPLACE_SESSION" : "MARKETPLACE_REFUND",
    referenceId: payment.enquiryId,
    reason: "Agreed session price change",
  };
  if (difference.gt(0)) await debitTokensInTransaction(tx, wallet);
  else await creditTokensInTransaction(tx, { ...wallet, refund: true });
  await ledger(tx, { type: difference.gt(0) ? "HOLD" : "REFUND", userId: payment.payerId, paymentId, actorId, tokens: difference.abs() });
  await notify(tx, payment.payerId, difference.gt(0) ? "SESSION_PAYMENT" : "PAYMENT_REFUNDED", "Held amount updated",
    `The held amount for your session is now ${split.total} tokens.`, payment.enquiryId);
  return tx.marketplacePayment.update({
    where: { id: paymentId },
    data: { amount: split.total, platformAmount: split.platform, providerAmount: split.provider },
  });
}

export async function paySession(userId: string, appointmentId: string) {
  return serializable(async (tx) => {
    const appointment = await tx.appointment.findFirst({
      where: { id: appointmentId, userId },
      include: { practitioner: { select: { userId: true } } },
    });
    if (!appointment) throw new PlatformError(404, "APPOINTMENT_NOT_FOUND", "Session not found.");
    if (appointment.status !== "CONFIRMED") {
      throw new PlatformError(409, "SESSION_NOT_CONFIRMED", "Only a confirmed session can be paid for.");
    }
    if (!appointment.paymentRequired || !appointment.tokenPrice) {
      throw new PlatformError(409, "PAYMENT_NOT_REQUIRED", "This session does not need a token payment.");
    }
    const payment = await holdPayment(tx, {
      enquiryId: appointment.enquiryId,
      appointmentId: appointment.id,
      payerId: userId,
      providerUserId: appointment.practitioner.userId,
      tokens: appointment.tokenPrice,
      settings: await getPlatformSettings(tx),
    });
    await notify(tx, appointment.practitioner.userId, "SESSION_PAYMENT", "Session paid",
      "A session has been paid for. Your share is held until the session is completed.", appointment.enquiryId);
    await addEvent(tx, appointment.enquiryId, userId, "PAID");
    return payment;
  });
}

export async function releasePayment(tx: Tx, paymentId: string, options: { actorId?: string; resolveDispute?: boolean } = {}) {
  const payment = await tx.marketplacePayment.findUnique({ where: { id: paymentId } });
  if (!payment || payment.status !== "HELD") return payment;
  if (payment.disputedAt && !options.resolveDispute) return payment;

  const settings = await getPlatformSettings(tx);
  const now = new Date();
  const updated = await tx.marketplacePayment.update({
    where: { id: payment.id },
    data: {
      status: "RELEASED",
      releasedAt: now,
      availableAt: new Date(now.getTime() + settings.earningsClearanceHours * 3600000),
      disputedAt: null,
      disputeReason: null,
    },
  });
  await ledger(tx, { type: "EARNING", userId: payment.providerUserId, paymentId, actorId: options.actorId, tokens: payment.providerAmount });
  await ledger(tx, { type: "PLATFORM_FEE", userId: payment.providerUserId, paymentId, actorId: options.actorId, tokens: payment.platformAmount });
  await notify(tx, payment.providerUserId, "PAYOUT_UPDATE", "Session earnings recorded",
    `${payment.providerAmount} tokens were added to your earnings.`, payment.enquiryId);
  if (payment.enquiryId) await addEvent(tx, payment.enquiryId, options.actorId, "PAYMENT_RELEASED");
  return updated;
}

export async function refundPayment(tx: Tx, paymentId: string, options: { actorId?: string } = {}) {
  const payment = await tx.marketplacePayment.findUnique({ where: { id: paymentId } });
  if (!payment || payment.status === "REFUNDED") return payment;
  const amount = payment.amount.minus(payment.refundedAmount);
  if (amount.gt(0)) {
    await creditTokensInTransaction(tx, {
      userId: payment.payerId,
      amount,
      featureKey: "MARKETPLACE_REFUND",
      referenceId: payment.id,
      reason: "Session refund",
      refund: true,
    });
    await ledger(tx, { type: "REFUND", userId: payment.payerId, paymentId, actorId: options.actorId, tokens: amount });
    await notify(tx, payment.payerId, "PAYMENT_REFUNDED", "Tokens refunded", `${amount} tokens were returned to your balance.`, payment.enquiryId);
  }
  if (payment.status === "RELEASED") {
    await ledger(tx, { type: "EARNING_REVERSED", userId: payment.providerUserId, paymentId, actorId: options.actorId, tokens: payment.providerAmount });
    await notify(tx, payment.providerUserId, "PAYOUT_UPDATE", "Earnings reversed",
      `${payment.providerAmount} tokens were removed from your earnings after a refund.`, payment.enquiryId);
  } else {
    await notify(tx, payment.providerUserId, "PAYMENT_REFUNDED", "Held payment refunded", "The held payment for a session was returned to the member.", payment.enquiryId);
  }
  if (payment.enquiryId) await addEvent(tx, payment.enquiryId, options.actorId, "REFUNDED");
  return tx.marketplacePayment.update({
    where: { id: payment.id },
    data: { status: "REFUNDED", refundedAt: new Date(), refundedAmount: payment.amount, disputedAt: null },
  });
}

export function cancellationRefundPercent(
  payment: { freeCancellationHours: number; lateRefundPercent: Prisma.Decimal },
  scheduledStart: Date,
  byPractitioner: boolean,
  now = Date.now()
) {
  if (byPractitioner) return 100;
  const hoursLeft = (scheduledStart.getTime() - now) / 3600000;
  return hoursLeft >= payment.freeCancellationHours ? 100 : Number(payment.lateRefundPercent);
}

export async function settleCancellation(tx: Tx, paymentId: string, refundPercent: number, actorId?: string) {
  const payment = await tx.marketplacePayment.findUniqueOrThrow({ where: { id: paymentId } });
  if (payment.status !== "HELD") return payment;
  const refunded = payment.amount.mul(refundPercent).div(100).toDecimalPlaces(6, Prisma.Decimal.ROUND_HALF_UP);
  if (refunded.gte(payment.amount)) return refundPayment(tx, paymentId, { actorId });
  if (refunded.gt(0)) {
    await creditTokensInTransaction(tx, {
      userId: payment.payerId,
      amount: refunded,
      featureKey: "MARKETPLACE_REFUND",
      referenceId: payment.id,
      reason: "Late cancellation partial refund",
      refund: true,
    });
    await ledger(tx, { type: "REFUND", userId: payment.payerId, paymentId, actorId, tokens: refunded });
    await notify(tx, payment.payerId, "PAYMENT_REFUNDED", "Partial refund", `${refunded} tokens were returned under the cancellation rules.`, payment.enquiryId);
  }
  const split = splitAmount(payment.amount.minus(refunded), payment.feePercent);
  await tx.marketplacePayment.update({
    where: { id: paymentId },
    data: { refundedAmount: refunded, platformAmount: split.platform, providerAmount: split.provider, disputedAt: null },
  });
  return releasePayment(tx, paymentId, { actorId, resolveDispute: true });
}
