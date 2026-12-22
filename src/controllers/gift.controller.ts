import { Prisma } from "@prisma/client";
import { throttleBlocked, throttleRecord } from "../services/authSecurity";
import {
  DAY_MS, deliver, expire, familyIdOf, GIFT_DESIGNS, GIFT_EXPIRY_DAYS, GIFT_MAX_SCHEDULE_DAYS, GIFT_MAX_TOKENS, GIFT_MESSAGE_MAX, GIFT_MIN_TOKENS, GIFT_PER_HOUR,
  GIFT_REQUEST_MAX, GIFT_STATUS, ineligibleReason, lockWallet, presentGifts, processGifts, RECIPIENT_TYPES, type RecipientType,
} from "../services/gift.service";
import { prisma, serializable } from "../services/platform.service";
import { audit, notify, notifyAdmins } from "../services/records";
import { creditTokensInTransaction, debitTokensInTransaction, tokenNumber } from "../services/token.service";
import { handled } from "../utils/handled";
import { fail, found, oneOf, optionalOf, pageOf, paging, text } from "./superadmin/shared";

const me = (req: any): string => req.user?.userId;

const SAFE_TEXT = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

function tokenAmount(value: unknown, label: string, min: number, max: number) {
  let amount: Prisma.Decimal;
  try {
    amount = new Prisma.Decimal(String(value ?? "").trim());
  } catch {
    return fail(422, "INVALID_TOKEN_AMOUNT", `${label} must be a number.`);
  }
  if (!amount.isFinite() || amount.lte(0)) fail(422, "INVALID_TOKEN_AMOUNT", `${label} must be greater than zero.`);
  if (amount.decimalPlaces() > 2) fail(422, "INVALID_TOKEN_PRECISION", "Use at most 2 decimal places.");
  if (amount.lt(min)) fail(422, "TOKEN_AMOUNT_TOO_LOW", `The smallest amount is ${min} token${min === 1 ? "" : "s"}.`);
  if (amount.gt(max)) fail(422, "TOKEN_AMOUNT_TOO_HIGH", `The largest amount is ${max} tokens.`);
  return amount;
}

function deliveryDate(body: any, now: Date) {
  const mode = oneOf(String(body?.delivery ?? "NOW").toUpperCase(), ["NOW", "SCHEDULED"] as const, "Delivery option");
  if (mode === "NOW") return { mode, at: now };
  const raw = typeof body?.deliverAt === "string" ? body.deliverAt.trim() : "";
  if (!raw) return fail(422, "MISSING_DATE", "Choose the date the gift should arrive.");
  const at = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T00:00:00.000Z`) : new Date(raw);
  if (Number.isNaN(at.getTime())) return fail(422, "INVALID_DATE", "That delivery date is not valid.");
  if (at.getTime() <= now.getTime()) return fail(422, "DATE_IN_PAST", "Choose a date in the future, or send the gift now.");
  if (at.getTime() > now.getTime() + GIFT_MAX_SCHEDULE_DAYS * DAY_MS) fail(422, "DATE_TOO_FAR", `Gifts can be scheduled up to ${GIFT_MAX_SCHEDULE_DAYS} days ahead.`);
  return { mode, at };
}

async function balanceOf(userId: string) {
  const wallet = await prisma.tokenWallet.findUnique({ where: { userId }, select: { balance: true } });
  return tokenNumber(wallet?.balance ?? 0);
}

export const giftOptions = handled(async (req, res) => {
  const userId = me(req);
  await processGifts({ userId, limit: 10 });
  const [user, familyId, balance, pending] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { companyId: true } }),
    familyIdOf(userId),
    balanceOf(userId),
    prisma.giftTokenRequest.findFirst({ where: { userId, status: "PENDING" }, orderBy: { createdAt: "desc" } }),
  ]);
  const [familyCount, crewCount] = await Promise.all([
    familyId ? prisma.familyMember.count({ where: { familyId, userId: { not: userId } } }) : 0,
    user?.companyId ? prisma.user.count({ where: { companyId: user.companyId, id: { not: userId }, status: "ACTIVE", role: { in: ["USER", "COMPANY_ADMIN"] } } }) : 0,
  ]);
  res.json({
    balance,
    designs: GIFT_DESIGNS,
    recipientTypes: [
      { type: "FAMILY", label: "Family member", available: familyCount > 0, count: familyCount },
      { type: "CREWMATE", label: "Crewmate", available: crewCount > 0, count: crewCount },
    ],
    limits: {
      minTokens: GIFT_MIN_TOKENS,
      maxTokens: GIFT_MAX_TOKENS,
      maxDecimals: 2,
      messageMax: GIFT_MESSAGE_MAX,
      maxScheduleDays: GIFT_MAX_SCHEDULE_DAYS,
      expiryDays: GIFT_EXPIRY_DAYS,
      perHour: GIFT_PER_HOUR,
      maxTokenRequest: GIFT_REQUEST_MAX,
    },
    pendingTokenRequest: pending ? { id: pending.id, tokens: tokenNumber(pending.tokens), createdAt: pending.createdAt } : null,
  });
});

export const giftRecipients = handled(async (req, res) => {
  const userId = me(req);
  const type = oneOf(String(req.query.type ?? "").toUpperCase(), RECIPIENT_TYPES, "Recipient type");
  const search = text(req.query.q, 80);
  const { limit } = paging(req.query, 30);
  const nameFilter = search ? { fullName: { contains: search, mode: "insensitive" as const } } : {};
  if (type === "FAMILY") {
    const familyId = await familyIdOf(userId);
    if (!familyId) return void res.json({ type, recipients: [], reason: "You are not part of a family yet." });
    const rows = await prisma.familyMember.findMany({
      where: { familyId, userId: { not: userId }, user: { status: "ACTIVE", ...nameFilter } },
      include: { user: { select: { id: true, fullName: true, avatarMode: true, avatarId: true } } },
      orderBy: { joinedAt: "asc" },
      take: limit,
    });
    return void res.json({ type, recipients: rows.map((row) => ({ id: row.user.id, name: row.user.fullName, relation: row.relation, avatarMode: row.user.avatarMode, avatarId: row.user.avatarId })) });
  }
  const mine = await prisma.user.findUnique({ where: { id: userId }, select: { companyId: true } });
  if (!mine?.companyId) return void res.json({ type, recipients: [], reason: "You are not part of a company yet." });
  const rows = await prisma.user.findMany({
    where: { companyId: mine.companyId, id: { not: userId }, status: "ACTIVE", role: { in: ["USER", "COMPANY_ADMIN"] }, ...nameFilter },
    select: { id: true, fullName: true, rank: true, avatarMode: true, avatarId: true },
    orderBy: { fullName: "asc" },
    take: limit,
  });
  res.json({ type, recipients: rows.map((row) => ({ id: row.id, name: row.fullName, rank: row.rank, avatarMode: row.avatarMode, avatarId: row.avatarId })) });
});

export const createGift = handled(async (req, res) => {
  const sender = me(req);
  const body = req.body || {};
  const type = oneOf(String(body.recipientType ?? "").toUpperCase(), RECIPIENT_TYPES, "Recipient type") as RecipientType;
  const recipientId = text(body.recipientId, 80);
  if (!recipientId) fail(422, "MISSING_RECIPIENT", "Choose who the gift is for.");
  const amount = tokenAmount(body.tokens, "Gift amount", GIFT_MIN_TOKENS, GIFT_MAX_TOKENS);
  const design = GIFT_DESIGNS.find((item) => item.id === String(body.design ?? "").trim().toLowerCase())?.id ?? fail(422, "INVALID_VALUE", `Gift card design must be one of ${GIFT_DESIGNS.map((item) => item.id).join(", ")}.`);
  const message = text(String(body.message ?? "").replace(SAFE_TEXT, ""), GIFT_MESSAGE_MAX) || null;
  const key = text(body.idempotencyKey ?? req.headers["idempotency-key"], 80) || null;
  const now = new Date();
  const timing = deliveryDate(body, now);

  if (key) {
    const existing = await prisma.gift.findUnique({ where: { senderId_idempotencyKey: { senderId: sender, idempotencyKey: key } } });
    if (existing) return void res.status(200).json({ duplicate: true, gift: (await presentGifts([existing], sender))[0], balance: await balanceOf(sender) });
  }

  if (await throttleBlocked(`gift-send:${sender}`, GIFT_PER_HOUR)) fail(429, "TOO_MANY_GIFTS", "You have sent a lot of gifts in a short time. Please try again later.");

  try {
    const result = await serializable(async (tx) => {
      const problem = await ineligibleReason(tx, sender, recipientId, type);
      if (problem) fail(422, "RECIPIENT_NOT_ALLOWED", problem);
      await lockWallet(tx, [sender]);
      const wallet = await tx.tokenWallet.findUniqueOrThrow({ where: { userId: sender } });
      if (wallet.balance.lt(amount)) {
        fail(409, "INSUFFICIENT_TOKENS", "You don't have enough tokens for this gift.", {
          balance: tokenNumber(wallet.balance), required: tokenNumber(amount), shortBy: tokenNumber(amount.minus(wallet.balance)), canRequestMore: true,
        });
      }
      const gift = await tx.gift.create({
        data: { senderId: sender, recipientId, recipientType: type, tokens: amount, design, message, status: "SCHEDULED", deliverAt: timing.at, idempotencyKey: key },
      });
      const recipient = await tx.user.findUniqueOrThrow({ where: { id: recipientId }, select: { fullName: true } });
      await debitTokensInTransaction(tx, { userId: sender, amount, featureKey: "GIFT_SENT", referenceId: gift.id, reason: `Gift for ${recipient.fullName}` });
      const stored = timing.mode === "NOW" ? (await deliver(tx, gift.id, now)) ?? gift : gift;
      return stored;
    });
    await throttleRecord(`gift-send:${sender}`, 3600000);
    res.status(201).json({ duplicate: false, gift: (await presentGifts([result], sender))[0], balance: await balanceOf(sender) });
  } catch (error: any) {
    if (error?.code === "P2002" && key) {
      const existing = await prisma.gift.findUnique({ where: { senderId_idempotencyKey: { senderId: sender, idempotencyKey: key } } });
      if (existing) return void res.status(200).json({ duplicate: true, gift: (await presentGifts([existing], sender))[0], balance: await balanceOf(sender) });
    }
    throw error;
  }
});

export const sentGifts = handled(async (req, res) => {
  const userId = me(req);
  await processGifts({ userId, limit: 20 });
  const { page, limit, skip, take } = paging(req.query);
  const status = optionalOf(String(req.query.status ?? "").toUpperCase(), GIFT_STATUS);
  const where: Prisma.GiftWhereInput = { senderId: userId, ...(status ? { status } : {}) };
  const [rows, total, scheduled, waiting] = await Promise.all([
    prisma.gift.findMany({ where, skip, take, orderBy: { createdAt: "desc" } }),
    prisma.gift.count({ where }),
    prisma.gift.count({ where: { senderId: userId, status: "SCHEDULED" } }),
    prisma.gift.count({ where: { senderId: userId, status: "SENT" } }),
  ]);
  res.json({ ...pageOf(await presentGifts(rows, userId), total, page, limit), stats: { scheduled, awaitingClaim: waiting } });
});

export const receivedGifts = handled(async (req, res) => {
  const userId = me(req);
  await processGifts({ userId, limit: 20 });
  const { page, limit, skip, take } = paging(req.query);
  const status = optionalOf(String(req.query.status ?? "").toUpperCase(), ["SENT", "CLAIMED", "EXPIRED"] as const);
  const where: Prisma.GiftWhereInput = { recipientId: userId, status: status ?? { in: ["SENT", "CLAIMED", "EXPIRED"] } };
  const [rows, total, unclaimed] = await Promise.all([
    prisma.gift.findMany({ where, skip, take, orderBy: [{ deliveredAt: "desc" }, { createdAt: "desc" }] }),
    prisma.gift.count({ where }),
    prisma.gift.count({ where: { recipientId: userId, status: "SENT" } }),
  ]);
  res.json({ ...pageOf(await presentGifts(rows, userId), total, page, limit), stats: { unclaimed } });
});

async function visibleGift(id: string, userId: string) {
  const gift = found(await prisma.gift.findUnique({ where: { id } }), "Gift");
  const isSender = gift.senderId === userId;
  const isRecipient = gift.recipientId === userId;
  if (!isSender && !isRecipient) fail(404, "NOT_FOUND", "Gift not found.");
  if (!isSender && !["SENT", "CLAIMED", "EXPIRED"].includes(gift.status)) fail(404, "NOT_FOUND", "Gift not found.");
  return gift;
}

export const getGift = handled(async (req, res) => {
  const userId = me(req);
  const first = await visibleGift(String(req.params.id), userId);
  if (first.status === "SCHEDULED" || first.status === "SENT") await processGifts({ userId, limit: 20 });
  const gift = await visibleGift(String(req.params.id), userId);
  res.json({ gift: (await presentGifts([gift], userId))[0] });
});

export const openGift = handled(async (req, res) => {
  const userId = me(req);
  await processGifts({ userId, limit: 20 });
  const gift = await visibleGift(String(req.params.id), userId);
  if (gift.recipientId !== userId) fail(403, "NOT_RECIPIENT", "Only the person who received the gift can open it.");
  const opened = gift.openedAt ? gift : await prisma.gift.update({ where: { id: gift.id }, data: { openedAt: new Date() } });
  res.json({ gift: (await presentGifts([opened], userId))[0] });
});

export const claimGift = handled(async (req, res) => {
  const userId = me(req);
  const id = String(req.params.id);
  const outcome = await serializable(async (tx) => {
    const gift = found(await tx.gift.findUnique({ where: { id } }), "Gift");
    if (gift.recipientId !== userId || gift.status === "SCHEDULED") fail(404, "NOT_FOUND", "Gift not found.");
    if (gift.status === "CLAIMED") fail(409, "ALREADY_CLAIMED", "You have already claimed this gift.");
    if (gift.status === "SENT" && gift.expiresAt && gift.expiresAt <= new Date()) {
      await expire(tx, gift.id);
      return { expired: true as const };
    }
    if (gift.status !== "SENT") fail(410, "GIFT_UNAVAILABLE", "This gift is no longer available.");
    const account = await tx.user.findUnique({ where: { id: userId }, select: { status: true } });
    if (account?.status !== "ACTIVE") fail(403, "ACCOUNT_NOT_ACTIVE", "Your account can't claim gifts right now.");
    await lockWallet(tx, [userId]);
    await creditTokensInTransaction(tx, { userId, amount: gift.tokens, featureKey: "GIFT_RECEIVED", referenceId: gift.id, reason: "Gift received" });
    const now = new Date();
    const updated = await tx.gift.update({ where: { id: gift.id }, data: { status: "CLAIMED", claimedAt: now, openedAt: gift.openedAt ?? now } });
    const recipient = await tx.user.findUnique({ where: { id: userId }, select: { fullName: true } });
    await notify(tx, gift.senderId, "SESSION_PAYMENT", "Your gift was claimed", `${recipient?.fullName ?? "Your recipient"} claimed your gift of ${tokenNumber(gift.tokens)} tokens.`, gift.id, "GIFT");
    return { expired: false as const, gift: updated };
  });
  if (outcome.expired) fail(410, "GIFT_EXPIRED", "This gift has expired and the tokens went back to the sender.");
  res.json({ gift: (await presentGifts([outcome.gift], userId))[0], balance: await balanceOf(userId) });
});

export const cancelGift = handled(async (req, res) => {
  const userId = me(req);
  const id = String(req.params.id);
  const gift = await serializable(async (tx) => {
    const current = found(await tx.gift.findUnique({ where: { id } }), "Gift");
    if (current.senderId !== userId) fail(404, "NOT_FOUND", "Gift not found.");
    if (current.status !== "SCHEDULED") fail(409, "CANNOT_CANCEL", current.status === "CANCELLED" ? "This gift was already cancelled." : "Only gifts that haven't been delivered yet can be cancelled.");
    await lockWallet(tx, [userId]);
    await creditTokensInTransaction(tx, { userId, amount: current.tokens, featureKey: "GIFT_REFUND", referenceId: current.id, reason: "Scheduled gift cancelled", refund: true });
    return tx.gift.update({ where: { id }, data: { status: "CANCELLED", cancelledAt: new Date() } });
  });
  res.json({ gift: (await presentGifts([gift], userId))[0], balance: await balanceOf(userId) });
});

export const requestMoreTokens = handled(async (req, res) => {
  const userId = me(req);
  const tokens = tokenAmount(req.body?.tokens, "Token amount", 1, GIFT_REQUEST_MAX);
  const note = text(String(req.body?.note ?? "").replace(SAFE_TEXT, ""), 500) || null;
  const created = await serializable(async (tx) => {
    const open = await tx.giftTokenRequest.findFirst({ where: { userId, status: "PENDING" } });
    if (open) fail(409, "REQUEST_PENDING", "You already have a request waiting. We will let you know when it is handled.");
    const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { fullName: true } });
    const row = await tx.giftTokenRequest.create({ data: { userId, tokens, note } });
    await notifyAdmins(tx, "SESSION_PAYMENT", "Token request for gifting", `${user.fullName} asked for ${tokenNumber(tokens)} more tokens.`, "GIFT_TOKEN_REQUEST", row.id);
    return row;
  });
  res.status(201).json({ request: { id: created.id, tokens: tokenNumber(created.tokens), status: created.status, createdAt: created.createdAt } });
});

export const myTokenRequests = handled(async (req, res) => {
  const rows = await prisma.giftTokenRequest.findMany({ where: { userId: me(req) }, orderBy: { createdAt: "desc" }, take: 20 });
  res.json({
    requests: rows.map((row) => ({
      id: row.id, tokens: tokenNumber(row.tokens), status: row.status, issuedTokens: row.issuedTokens === null ? null : tokenNumber(row.issuedTokens),
      note: row.note, createdAt: row.createdAt, resolvedAt: row.resolvedAt,
    })),
  });
});

export const listGiftTokenRequests = handled(async (req, res) => {
  const { page, limit, skip, take } = paging(req.query);
  const status = optionalOf(String(req.query.status ?? "").toUpperCase(), ["PENDING", "ISSUED", "DECLINED"] as const);
  const where: Prisma.GiftTokenRequestWhereInput = status ? { status } : {};
  const [rows, total, pending] = await Promise.all([
    prisma.giftTokenRequest.findMany({ where, skip, take, orderBy: { createdAt: "desc" } }),
    prisma.giftTokenRequest.count({ where }),
    prisma.giftTokenRequest.count({ where: { status: "PENDING" } }),
  ]);
  const users = await prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((row) => row.userId))] } }, select: { id: true, fullName: true, email: true } });
  const byId = new Map(users.map((user) => [user.id, user]));
  const balances = await prisma.tokenWallet.findMany({ where: { userId: { in: users.map((user) => user.id) } }, select: { userId: true, balance: true } });
  const balanceOfUser = new Map(balances.map((row) => [row.userId, tokenNumber(row.balance)]));
  res.json({
    ...pageOf(rows.map((row) => ({
      id: row.id, tokens: tokenNumber(row.tokens), note: row.note, status: row.status, createdAt: row.createdAt, resolvedAt: row.resolvedAt,
      issuedTokens: row.issuedTokens === null ? null : tokenNumber(row.issuedTokens),
      user: byId.get(row.userId) ?? null, currentBalance: balanceOfUser.get(row.userId) ?? 0,
    })), total, page, limit),
    stats: { pending },
  });
});

export const resolveGiftTokenRequest = handled(async (req, res) => {
  const id = String(req.params.id);
  const action = oneOf(String(req.body?.action ?? "").toUpperCase(), ["ISSUE", "DECLINE"] as const, "Action");
  const record = await serializable(async (tx) => {
    const current = found(await tx.giftTokenRequest.findUnique({ where: { id } }), "Token request");
    if (current.status !== "PENDING") fail(409, "ALREADY_RESOLVED", "This request has already been handled.");
    const issued = action === "ISSUE" ? (req.body?.tokens === undefined ? current.tokens : tokenAmount(req.body.tokens, "Token amount", 1, GIFT_REQUEST_MAX)) : null;
    if (issued) {
      await lockWallet(tx, [current.userId]);
      await creditTokensInTransaction(tx, { userId: current.userId, amount: issued, featureKey: "GIFT_TOP_UP", referenceId: current.id, reason: "Tokens issued for gifting", source: "ADMIN" });
    }
    const updated = await tx.giftTokenRequest.update({
      where: { id },
      data: { status: action === "ISSUE" ? "ISSUED" : "DECLINED", resolvedById: req.user!.userId, resolvedAt: new Date(), issuedTokens: issued },
    });
    await notify(tx, current.userId, "SESSION_PAYMENT", action === "ISSUE" ? "Tokens added" : "Token request declined",
      action === "ISSUE" ? `${tokenNumber(issued!)} tokens were added to your wallet.` : "Your token request was declined. Contact Anandüm for details.", id, "GIFT_TOKEN_REQUEST");
    await audit(tx, {
      actorId: req.user!.userId, action: action === "ISSUE" ? "GIFT_TOKEN_REQUEST_ISSUED" : "GIFT_TOKEN_REQUEST_DECLINED", targetType: "USER", targetId: current.userId,
      reason: text(req.body?.reason, 500) || "Handled by super admin", after: { requestId: id, tokens: issued ? tokenNumber(issued) : 0 },
    });
    return updated;
  });
  res.json({ request: { ...record, tokens: tokenNumber(record.tokens), issuedTokens: record.issuedTokens === null ? null : tokenNumber(record.issuedTokens) } });
});
