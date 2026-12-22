import { Prisma } from "@prisma/client";
import { prisma, serializable, type Tx } from "./platform.service";
import { notify } from "./records";
import { creditTokensInTransaction, tokenNumber } from "./token.service";

const envNumber = (name: string, fallback: number) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

export const GIFT_MIN_TOKENS = 1;
export const GIFT_MAX_TOKENS = envNumber("GIFT_MAX_TOKENS", 1000);
export const GIFT_EXPIRY_DAYS = envNumber("GIFT_EXPIRY_DAYS", 30);
export const GIFT_MAX_SCHEDULE_DAYS = envNumber("GIFT_MAX_SCHEDULE_DAYS", 90);
export const GIFT_PER_HOUR = envNumber("GIFT_PER_HOUR", 20);
export const GIFT_MESSAGE_MAX = 300;
export const GIFT_REQUEST_MAX = 10000;
export const DAY_MS = 86400000;

export const GIFT_DESIGNS = [
  { id: "ocean", name: "Open ocean" },
  { id: "sunrise", name: "Sunrise at sea" },
  { id: "lighthouse", name: "Lighthouse" },
  { id: "compass", name: "Compass" },
  { id: "anchor", name: "Safe harbour" },
  { id: "celebration", name: "Celebration" },
] as const;

export const RECIPIENT_TYPES = ["FAMILY", "CREWMATE"] as const;
export type RecipientType = (typeof RECIPIENT_TYPES)[number];

export const GIFT_STATUS = ["SCHEDULED", "SENT", "CLAIMED", "CANCELLED", "EXPIRED", "RETURNED"] as const;

const MEMBER_ROLES = ["USER", "COMPANY_ADMIN"];

export async function familyIdOf(userId: string, db: Tx | typeof prisma = prisma) {
  const row = await db.familyMember.findUnique({ where: { userId }, select: { familyId: true } });
  return row?.familyId ?? null;
}

export async function ineligibleReason(db: Tx | typeof prisma, senderId: string, recipientId: string, type: RecipientType): Promise<string | null> {
  if (senderId === recipientId) return "You cannot send a gift to yourself.";
  const [sender, recipient] = await Promise.all([
    db.user.findUnique({ where: { id: senderId }, select: { companyId: true } }),
    db.user.findUnique({ where: { id: recipientId }, select: { id: true, status: true, role: true, companyId: true } }),
  ]);
  if (!recipient || recipient.status !== "ACTIVE") return "This person can't receive gifts right now.";
  if (type === "FAMILY") {
    const [mine, theirs] = await Promise.all([familyIdOf(senderId, db), familyIdOf(recipientId, db)]);
    if (!mine || mine !== theirs) return "That person is not in your family.";
    return null;
  }
  if (!sender?.companyId || sender.companyId !== recipient.companyId) return "That person is not in your company.";
  if (!MEMBER_ROLES.includes(recipient.role)) return "This person can't receive gifts right now.";
  return null;
}

export async function lockWallet(tx: Tx, userIds: string[]) {
  const ids = [...new Set(userIds)].sort();
  for (const userId of ids) {
    await tx.tokenWallet.upsert({ where: { userId }, update: {}, create: { userId, balance: new Prisma.Decimal(0) } });
  }
  await tx.$queryRaw`SELECT "id" FROM "TokenWallet" WHERE "userId" IN (${Prisma.join(ids)}) ORDER BY "userId" FOR UPDATE`;
}

const sum = (value: Prisma.Decimal) => tokenNumber(value);

async function refund(tx: Tx, gift: { id: string; senderId: string; tokens: Prisma.Decimal }, reason: string) {
  await lockWallet(tx, [gift.senderId]);
  await creditTokensInTransaction(tx, { userId: gift.senderId, amount: gift.tokens, featureKey: "GIFT_REFUND", referenceId: gift.id, reason, refund: true });
}

async function nameOf(tx: Tx, id: string) {
  return (await tx.user.findUnique({ where: { id }, select: { fullName: true } }))?.fullName ?? "Someone";
}

export async function deliver(tx: Tx, giftId: string, now = new Date()) {
  const gift = await tx.gift.findUnique({ where: { id: giftId } });
  if (!gift || gift.status !== "SCHEDULED") return null;
  const problem = await ineligibleReason(tx, gift.senderId, gift.recipientId, gift.recipientType as RecipientType);
  if (problem) {
    await refund(tx, gift, "Scheduled gift could not be delivered");
    await notify(tx, gift.senderId, "SESSION_PAYMENT", "Gift returned", `Your scheduled gift of ${sum(gift.tokens)} tokens could not be delivered, so the tokens are back in your wallet.`, gift.id, "GIFT");
    return tx.gift.update({ where: { id: gift.id }, data: { status: "RETURNED", returnedAt: now } });
  }
  const updated = await tx.gift.update({ where: { id: gift.id }, data: { status: "SENT", deliveredAt: now, expiresAt: new Date(now.getTime() + GIFT_EXPIRY_DAYS * DAY_MS) } });
  await notify(tx, gift.recipientId, "SESSION_PAYMENT", "You received a gift", `${await nameOf(tx, gift.senderId)} sent you a gift of ${sum(gift.tokens)} tokens.`, gift.id, "GIFT");
  return updated;
}

export async function expire(tx: Tx, giftId: string, now = new Date()) {
  const gift = await tx.gift.findUnique({ where: { id: giftId } });
  if (!gift || gift.status !== "SENT" || !gift.expiresAt || gift.expiresAt > now) return null;
  await refund(tx, gift, "Gift was not claimed in time");
  await notify(tx, gift.senderId, "SESSION_PAYMENT", "Gift expired", `Your gift of ${sum(gift.tokens)} tokens was not claimed, so the tokens are back in your wallet.`, gift.id, "GIFT");
  return tx.gift.update({ where: { id: gift.id }, data: { status: "EXPIRED", returnedAt: now } });
}

export async function processGifts(options: { userId?: string; limit?: number } = {}) {
  const now = new Date();
  const take = options.limit ?? 50;
  const mine = options.userId ? { OR: [{ senderId: options.userId }, { recipientId: options.userId }] } : {};
  const [due, lapsed] = await Promise.all([
    prisma.gift.findMany({ where: { ...mine, status: "SCHEDULED", deliverAt: { lte: now } }, select: { id: true }, orderBy: { deliverAt: "asc" }, take }),
    prisma.gift.findMany({ where: { ...mine, status: "SENT", expiresAt: { lte: now } }, select: { id: true }, orderBy: { expiresAt: "asc" }, take }),
  ]);
  let delivered = 0;
  let expired = 0;
  for (const item of due) {
    try {
      if (await serializable((tx) => deliver(tx, item.id, now))) delivered += 1;
    } catch (error) {
      console.error("gift delivery:", error);
    }
  }
  for (const item of lapsed) {
    try {
      if (await serializable((tx) => expire(tx, item.id, now))) expired += 1;
    } catch (error) {
      console.error("gift expiry:", error);
    }
  }
  return { delivered, expired };
}

type GiftRow = Awaited<ReturnType<typeof prisma.gift.findUniqueOrThrow>>;

export async function presentGifts(rows: GiftRow[], viewerId: string) {
  const ids = [...new Set(rows.flatMap((row) => [row.senderId, row.recipientId]))];
  const users = ids.length
    ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, fullName: true, avatarMode: true, avatarId: true } })
    : [];
  const byId = new Map(users.map((user) => [user.id, user]));
  const person = (id: string) => {
    const user = byId.get(id);
    return { id, name: user?.fullName ?? "Former member", avatarMode: user?.avatarMode ?? "INITIALS", avatarId: user?.avatarId ?? null };
  };
  return rows.map((row) => {
    const sent = row.senderId === viewerId;
    return {
      id: row.id,
      direction: sent ? "SENT" : "RECEIVED",
      status: row.status,
      tokens: sum(row.tokens),
      recipientType: row.recipientType,
      design: GIFT_DESIGNS.find((item) => item.id === row.design) ?? { id: row.design, name: row.design },
      message: row.message,
      sender: person(row.senderId),
      recipient: person(row.recipientId),
      deliverAt: row.deliverAt,
      scheduled: row.deliverAt.getTime() - row.createdAt.getTime() > 60000,
      deliveredAt: row.deliveredAt,
      opened: Boolean(row.openedAt),
      openedAt: row.openedAt,
      claimedAt: row.claimedAt,
      cancelledAt: row.cancelledAt,
      returnedAt: row.returnedAt,
      expiresAt: row.expiresAt,
      canCancel: sent && row.status === "SCHEDULED",
      canClaim: !sent && row.status === "SENT",
      createdAt: row.createdAt,
    };
  });
}
