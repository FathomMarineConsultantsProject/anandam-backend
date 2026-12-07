import { PayoutStatus, Prisma } from "@prisma/client";
import {
  PlatformError,
  TOKEN_PRICE_INR,
  Tx,
  getPlatformSettings,
  prisma,
  refundPayment,
  releasePayment,
  serializable,
} from "./platform.service";
import { addEvent, audit, ledger, notify, notifyAdmins } from "./records";
import { tokenDecimal } from "./token.service";
import { openFields, sealField } from "../utils/messageCrypto";

const zero = () => new Prisma.Decimal(0);

export async function earningsSummary(tx: Tx, userId: string) {
  const now = new Date();
  const [payments, payouts] = await Promise.all([
    tx.marketplacePayment.findMany({
      where: { providerUserId: userId, status: { in: ["HELD", "RELEASED"] } },
      select: { status: true, destination: true, amount: true, refundedAmount: true, platformAmount: true, providerAmount: true, availableAt: true, disputedAt: true },
    }),
    tx.payoutRequest.groupBy({ by: ["status"], where: { userId }, _sum: { amount: true } }),
  ]);
  const totals = { gross: zero(), fees: zero(), net: zero(), pending: zero(), clearing: zero(), disputed: zero(), cleared: zero(), walletCredited: zero() };
  for (const item of payments) {
    if (item.status === "HELD") {
      totals.pending = totals.pending.plus(item.providerAmount);
      if (item.disputedAt) totals.disputed = totals.disputed.plus(item.providerAmount);
      continue;
    }
    totals.gross = totals.gross.plus(item.amount.minus(item.refundedAmount));
    totals.fees = totals.fees.plus(item.platformAmount);
    totals.net = totals.net.plus(item.providerAmount);
    if (item.destination !== "EARNINGS") totals.walletCredited = totals.walletCredited.plus(item.providerAmount);
    else if (item.disputedAt) totals.disputed = totals.disputed.plus(item.providerAmount);
    else if (item.availableAt && item.availableAt > now) totals.clearing = totals.clearing.plus(item.providerAmount);
    else totals.cleared = totals.cleared.plus(item.providerAmount);
  }
  const sum = (...statuses: PayoutStatus[]) => payouts
    .filter((row) => statuses.includes(row.status))
    .reduce((total, row) => total.plus(row._sum.amount || 0), zero());
  const reserved = sum("REQUESTED", "APPROVED");
  const paidOut = sum("PAID");
  return { ...totals, reserved, paidOut, available: totals.cleared.minus(reserved).minus(paidOut), tokenRateInr: TOKEN_PRICE_INR };
}

export function presentPayout<T extends { details: string }>(payout: T, withDetails: boolean) {
  const { details, ...rest } = payout;
  return withDetails ? openFields({ ...rest, details }) : rest;
}

export async function requestPayout(userId: string, input: any) {
  const key = typeof input?.idempotencyKey === "string" ? input.idempotencyKey.trim().slice(0, 80) : "";
  if (key.length < 8) throw new PlatformError(422, "MISSING_IDEMPOTENCY_KEY", "Refresh the page and try again.");
  const details = typeof input?.details === "string" ? input.details.trim().slice(0, 500) : "";
  if (details.length < 5) throw new PlatformError(422, "DETAILS_REQUIRED", "Tell us where the money should be sent.");
  const amount = tokenDecimal(input?.tokens, "Cash-out amount");
  const sealed = sealField(details);

  const previous = (tx: Tx) => tx.payoutRequest.findUnique({ where: { userId_idempotencyKey: { userId, idempotencyKey: key } } });
  try {
    return await serializable(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
      const existing = await previous(tx);
      if (existing) return existing;
      const [settings, summary] = await Promise.all([getPlatformSettings(tx), earningsSummary(tx, userId)]);
      if (amount.lt(settings.minimumPayoutTokens)) {
        throw new PlatformError(422, "BELOW_MINIMUM", `The smallest cash-out is ${settings.minimumPayoutTokens} tokens.`);
      }
      if (amount.gt(summary.available)) {
        throw new PlatformError(409, "INSUFFICIENT_EARNINGS", `You can cash out up to ${summary.available} tokens of earnings.`);
      }
      const payout = await tx.payoutRequest.create({
        data: {
          userId,
          amount,
          tokenRateInr: TOKEN_PRICE_INR,
          amountInr: amount.mul(TOKEN_PRICE_INR).toDecimalPlaces(2, Prisma.Decimal.ROUND_DOWN),
          details: sealed,
          idempotencyKey: key,
        },
      });
      await ledger(tx, { type: "PAYOUT_RESERVED", userId, payoutId: payout.id, actorId: userId, tokens: amount });
      await notify(tx, userId, "PAYOUT_UPDATE", "Cash-out requested", `${amount} tokens are reserved while your request is reviewed.`, payout.id, "PAYOUT");
      await notifyAdmins(tx, "PAYOUT_UPDATE", "Cash-out to review", "A practitioner asked to cash out earnings.", "ADMIN_PAYOUT", payout.id);
      return payout;
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const saved = await previous(prisma);
      if (saved) return saved;
    }
    throw error;
  }
}

const PAYOUT_ACTIONS = {
  approve: { from: ["REQUESTED"], to: "APPROVED", ledger: "PAYOUT_APPROVED", message: "Your cash-out was approved and is being processed." },
  reject: { from: ["REQUESTED"], to: "REJECTED", ledger: "PAYOUT_RETURNED", message: "Your cash-out was rejected. The tokens are available again." },
  paid: { from: ["APPROVED"], to: "PAID", ledger: "PAYOUT_PAID", message: "Your cash-out was marked as paid." },
  failed: { from: ["APPROVED"], to: "FAILED", ledger: "PAYOUT_RETURNED", message: "Your cash-out payment failed. The tokens are available again." },
} as const;

export const requireReason = (value: unknown) => {
  const reason = typeof value === "string" ? value.trim().slice(0, 500) : "";
  if (reason.length < 3) throw new PlatformError(422, "REASON_REQUIRED", "Add a short reason for the audit log.");
  return reason;
};

export async function transitionPayout(actorId: string, payoutId: string, action: string, input: any) {
  const rule = PAYOUT_ACTIONS[action as keyof typeof PAYOUT_ACTIONS];
  if (!rule) throw new PlatformError(404, "NOT_FOUND", "Unknown payout action.");
  const reason = requireReason(input?.reason);
  const reference = typeof input?.paymentReference === "string" ? input.paymentReference.trim().slice(0, 120) : "";
  if (action === "paid" && reference.length < 3) {
    throw new PlatformError(422, "REFERENCE_REQUIRED", "Enter the bank or payment reference of the transfer you made.");
  }
  try {
    return await serializable(async (tx) => {
      const before = await tx.payoutRequest.findUnique({ where: { id: payoutId } });
      if (!before) throw new PlatformError(404, "PAYOUT_NOT_FOUND", "Cash-out request not found.");
      const changed = await tx.payoutRequest.updateMany({
        where: { id: payoutId, status: { in: [...rule.from] } },
        data: {
          status: rule.to,
          note: reason,
          reviewedById: actorId,
          reviewedAt: new Date(),
          ...(action === "paid" ? { paymentReference: reference, paidAt: new Date() } : {}),
        },
      });
      if (!changed.count) throw new PlatformError(409, "PAYOUT_STATE_CHANGED", `This request is ${before.status.toLowerCase()} and cannot be changed that way.`);
      const after = await tx.payoutRequest.findUniqueOrThrow({ where: { id: payoutId } });
      await ledger(tx, { type: rule.ledger, userId: after.userId, payoutId, actorId, tokens: after.amount });
      await audit(tx, {
        actorId, action: `PAYOUT_${rule.to}`, targetType: "PAYOUT", targetId: payoutId, reason,
        before: { status: before.status }, after: { status: after.status, paymentReference: after.paymentReference },
      });
      await notify(tx, after.userId, "PAYOUT_UPDATE", "Cash-out update", rule.message, payoutId, "PAYOUT");
      return after;
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new PlatformError(409, "REFERENCE_USED", "That payment reference is already recorded on another cash-out.");
    }
    throw error;
  }
}

async function closeRefundedBooking(tx: Tx, enquiryId: string, actorId: string) {
  const enquiry = await tx.marketplaceEnquiry.findUnique({ where: { id: enquiryId }, include: { appointment: true, practitioner: { select: { userId: true } } } });
  if (!enquiry) return;
  const { appointment } = enquiry;
  const open = appointment
    ? appointment.status === "CONFIRMED" && !(appointment.userJoinedAt && appointment.practitionerJoinedAt)
    : !["DECLINED", "CLOSED"].includes(enquiry.status);
  if (!open) return;
  if (appointment) await tx.appointment.update({ where: { id: appointment.id }, data: { status: "CANCELLED", cancelledAt: new Date() } });
  await tx.sessionProposal.updateMany({ where: { enquiryId, status: "PENDING" }, data: { status: "SUPERSEDED", respondedAt: new Date() } });
  await tx.marketplaceEnquiry.update({ where: { id: enquiryId }, data: { status: "CLOSED", closedReason: "CANCELLED", expiresAt: null, closedAt: new Date() } });
  await addEvent(tx, enquiryId, actorId, "CANCELLED");
  for (const userId of [enquiry.userId, enquiry.practitioner.userId]) {
    await notify(tx, userId, "SESSION_CANCELLED", "Booking cancelled", "The platform team refunded the payment and cancelled this booking.", enquiryId);
  }
}

async function releaseForAdmin(tx: Tx, paymentId: string, actorId: string) {
  const released = await releasePayment(tx, paymentId, { actorId, resolveDispute: true });
  if (released?.appointmentId) {
    await tx.appointment.updateMany({
      where: { id: released.appointmentId, status: "COMPLETED", confirmedAt: null },
      data: { confirmedAt: new Date(), confirmedBy: "ADMIN" },
    });
  }
  return released;
}

export async function adminResolvePayment(actorId: string, paymentId: string, action: string, input: any) {
  if (action !== "release" && action !== "refund") throw new PlatformError(404, "NOT_FOUND", "Unknown payment action.");
  const reason = requireReason(input?.reason);
  return serializable(async (tx) => {
    const before = await tx.marketplacePayment.findUnique({ where: { id: paymentId } });
    if (!before) throw new PlatformError(404, "PAYMENT_NOT_FOUND", "Payment not found.");
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${before.providerUserId} FOR UPDATE`;
    const reversible = before.status === "RELEASED" && before.destination === "EARNINGS";
    if (before.status !== "HELD" && !(action === "refund" && reversible)) {
      if (action === "release" && before.status === "RELEASED" && before.disputedAt) {
        await tx.marketplacePayment.update({ where: { id: paymentId }, data: { disputedAt: null, disputeReason: null } });
      } else {
        throw new PlatformError(409, "PAYMENT_SETTLED", "This payment has already been settled.");
      }
    }
    if (action === "release" && before.status === "HELD" && before.enquiryId && !(await tx.appointment.findFirst({ where: { enquiryId: before.enquiryId } }))) {
      throw new PlatformError(409, "NOT_CONFIRMED", "This booking is not confirmed yet, so its payment cannot be released.");
    }
    if (action === "refund" && reversible) {
      const counted = !before.disputedAt && (!before.availableAt || before.availableAt <= new Date());
      const summary = await earningsSummary(tx, before.providerUserId);
      if (counted && summary.available.lt(before.providerAmount)) {
        throw new PlatformError(409, "EARNINGS_WITHDRAWN", "These earnings are reserved or paid out. Resolve the cash-out first.");
      }
    }
    const after = action === "release"
      ? (before.status === "HELD"
        ? await releaseForAdmin(tx, paymentId, actorId)
        : await tx.marketplacePayment.findUniqueOrThrow({ where: { id: paymentId } }))
      : await refundPayment(tx, paymentId, { actorId });
    if (action === "refund" && before.enquiryId) await closeRefundedBooking(tx, before.enquiryId, actorId);
    const snapshot = (value: typeof before) => ({ status: value.status, refundedAmount: value.refundedAmount, disputed: Boolean(value.disputedAt) });
    await audit(tx, {
      actorId, action: action === "release" ? "PAYMENT_RELEASED" : "PAYMENT_REFUNDED", targetType: "PAYMENT", targetId: paymentId,
      reason, before: snapshot(before), after: snapshot(after),
    });
    return after;
  });
}
