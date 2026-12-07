import { Request, Response } from "express";
import { randomBytes } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { emailProblem, normalizeEmail } from "../utils/validation";
import { mailAvailable, sendFamilyInviteEmail } from "../utils/mailer";
import { throttleBlocked, throttleRecord } from "../services/authSecurity";
import { TokenServiceError, creditTokensInTransaction, debitTokensInTransaction, tokenDecimal, tokenNumber } from "../services/token.service";

const prisma = new PrismaClient();

export const MAX_FAMILY_SIZE = 8;
const MAX_PENDING = 10;
const INVITE_DAYS = 14;
const RELATIONS = ["Partner", "Parent", "Child", "Sibling", "Grandparent", "Other"];
const MAX_TRANSFER = 1000;

class FamilyError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

const fail = (status: number, code: string, message: string): never => {
  throw new FamilyError(status, code, message);
};

const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");

const userId = (req: Request): string => {
  const id = (req as any).user?.userId;
  return typeof id === "string" && id ? id : fail(401, "UNAUTHORIZED", "Sign in to manage your family.");
};

const handled = (run: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response) => {
  try {
    await run(req, res);
  } catch (error: any) {
    if (error instanceof FamilyError) {
      res.status(error.status).json({ code: error.code, message: error.message });
      return;
    }
    if (error instanceof TokenServiceError) {
      res.status((error as any).statusCode || 400).json({ code: (error as any).code || "TOKEN_ERROR", message: error.message });
      return;
    }
    console.error("Family API error:", error);
    res.status(500).json({ code: "FAMILY_ERROR", message: "Something went wrong. Please try again." });
  }
};

const relationOf = (value: unknown) => {
  const picked = text(value, 30);
  return RELATIONS.find((item) => item.toLowerCase() === picked.toLowerCase()) || "Other";
};

const joinPath = (token: string) => `/family/join/${encodeURIComponent(token)}`;

const memberRows = {
  include: { user: { select: { id: true, fullName: true, avatarMode: true, avatarId: true } } },
  orderBy: { joinedAt: "asc" as const },
};

async function loadFamily(id: string) {
  return prisma.family.findUnique({
    where: { id },
    include: {
      members: memberRows,
      invites: { where: { status: "PENDING", expiresAt: { gt: new Date() } }, orderBy: { createdAt: "desc" } },
      transfers: { orderBy: { createdAt: "desc" }, take: 30 },
    },
  });
}

async function present(family: NonNullable<Awaited<ReturnType<typeof loadFamily>>>, me: string) {
  const owner = family.ownerId === me;
  const mine = family.members.find((member) => member.userId === me);
  const canInvite = owner || Boolean(mine?.canInvite);
  const canSendTokens = owner || Boolean(mine?.canSendTokens);
  const wallet = await prisma.tokenWallet.findUnique({ where: { userId: me }, select: { balance: true } });
  const names = new Map(family.members.map((member) => [member.userId, member.user.fullName]));
  const visibleTransfers = family.transfers.filter((item) => owner || item.fromUserId === me || item.toUserId === me);
  return {
    id: family.id,
    name: family.name,
    isOwner: owner,
    maxMembers: MAX_FAMILY_SIZE,
    maxTransfer: MAX_TRANSFER,
    you: { canInvite, canSendTokens, balance: wallet ? tokenNumber(wallet.balance) : 0 },
    members: family.members.map((member) => ({
      userId: member.userId,
      name: member.user.fullName,
      relation: member.relation,
      role: member.role,
      joinedAt: member.joinedAt,
      isYou: member.userId === me,
      avatarMode: member.user.avatarMode,
      avatarId: member.user.avatarId,
      canInvite: member.role === "OWNER" || member.canInvite,
      canSendTokens: member.role === "OWNER" || member.canSendTokens,
    })),
    invites: family.invites
      .filter((invite) => owner || invite.invitedById === me)
      .map((invite) => ({
        id: invite.id,
        email: invite.email,
        relation: invite.relation,
        expiresAt: invite.expiresAt,
        createdAt: invite.createdAt,
        joinPath: joinPath(invite.token),
      })),
    transfers: visibleTransfers.map((item) => ({
      id: item.id,
      from: names.get(item.fromUserId) || "Former member",
      to: names.get(item.toUserId) || "Former member",
      fromYou: item.fromUserId === me,
      toYou: item.toUserId === me,
      tokens: tokenNumber(item.amount),
      note: item.note,
      createdAt: item.createdAt,
    })),
  };
}

async function myFamilyId(id: string) {
  const row = await prisma.familyMember.findUnique({ where: { userId: id }, select: { familyId: true } });
  return row?.familyId || null;
}

export const getMyFamily = handled(async (req, res) => {
  const me = userId(req);
  const familyId = await myFamilyId(me);
  if (!familyId) {
    res.json({ family: null, relations: RELATIONS });
    return;
  }
  const family = await loadFamily(familyId);
  res.json({ family: family ? await present(family, me) : null, relations: RELATIONS });
});

export const createFamily = handled(async (req, res) => {
  const me = userId(req);
  const name = text(req.body?.name, 60);
  if (name.length < 2) fail(422, "INVALID_NAME", "Give your family a name of at least 2 characters.");
  if (await myFamilyId(me)) fail(409, "ALREADY_IN_FAMILY", "You are already part of a family.");
  try {
    const created = await prisma.$transaction(async (tx) => {
      const family = await tx.family.create({ data: { name, ownerId: me } });
      await tx.familyMember.create({ data: { familyId: family.id, userId: me, relation: "Self", role: "OWNER", canInvite: true, canSendTokens: true } });
      return family;
    });
    const family = await loadFamily(created.id);
    res.status(201).json({ family: await present(family!, me) });
  } catch (error: any) {
    if (error?.code === "P2002") fail(409, "ALREADY_IN_FAMILY", "You are already part of a family.");
    throw error;
  }
});

export const renameFamily = handled(async (req, res) => {
  const me = userId(req);
  const familyId = await myFamilyId(me);
  const name = text(req.body?.name, 60);
  if (!familyId) fail(404, "NO_FAMILY", "You don't have a family yet.");
  if (name.length < 2) fail(422, "INVALID_NAME", "Give your family a name of at least 2 characters.");
  const updated = await prisma.family.updateMany({ where: { id: familyId!, ownerId: me }, data: { name } });
  if (!updated.count) fail(403, "OWNER_ONLY", "Only the person who created the family can change it.");
  res.json({ family: await present((await loadFamily(familyId!))!, me) });
});

export const deleteFamily = handled(async (req, res) => {
  const me = userId(req);
  const removed = await prisma.family.deleteMany({ where: { ownerId: me } });
  if (!removed.count) fail(404, "NO_FAMILY", "You don't have a family to delete.");
  res.json({ deleted: true });
});

export const createFamilyInvite = handled(async (req, res) => {
  const me = userId(req);
  const familyId = await myFamilyId(me);
  if (!familyId) fail(404, "NO_FAMILY", "Create your family first.");
  const family = await prisma.family.findUnique({ where: { id: familyId! }, include: { owner: { select: { fullName: true } } } });
  const membership = await prisma.familyMember.findUnique({ where: { userId: me }, select: { canInvite: true } });
  if (family!.ownerId !== me && !membership?.canInvite) fail(403, "NOT_ALLOWED", "The person who created the family hasn't given you permission to invite people.");
  const inviter = await prisma.user.findUnique({ where: { id: me }, select: { fullName: true } });

  const rawEmail = text(req.body?.email, 254);
  let email: string | null = null;
  if (rawEmail) {
    email = normalizeEmail(rawEmail);
    const problem = emailProblem(email);
    if (problem) fail(422, "INVALID_EMAIL", problem);
  }
  const relation = relationOf(req.body?.relation);

  const blocked = await throttleBlocked(`family-invite:${me}`, 20);
  if (blocked) fail(429, "TOO_MANY_INVITES", "You have sent a lot of invitations. Please try again later.");
  await throttleRecord(`family-invite:${me}`, 3600000);

  const now = new Date();
  const [members, pending] = await Promise.all([
    prisma.familyMember.count({ where: { familyId: familyId! } }),
    prisma.familyInvite.count({ where: { familyId: familyId!, status: "PENDING", expiresAt: { gt: now } } }),
  ]);
  if (members + pending >= MAX_FAMILY_SIZE) {
    fail(409, "FAMILY_FULL", `A family can have up to ${MAX_FAMILY_SIZE} people, counting open invitations.`);
  }
  if (pending >= MAX_PENDING) fail(409, "TOO_MANY_OPEN", "Cancel an open invitation before adding another.");

  if (email) {
    const existing = await prisma.user.findFirst({ where: { email: { equals: email, mode: "insensitive" } }, select: { id: true } });
    if (existing && (await prisma.familyMember.findUnique({ where: { userId: existing.id } }))) {
      const same = (await myFamilyId(existing.id)) === familyId;
      fail(409, same ? "ALREADY_MEMBER" : "ALREADY_IN_ANOTHER_FAMILY", same ? "That person is already in your family." : "That person is already part of a family.");
    }
    const duplicate = await prisma.familyInvite.findFirst({ where: { familyId: familyId!, email, status: "PENDING", expiresAt: { gt: now } } });
    if (duplicate) fail(409, "ALREADY_INVITED", "That email already has an open invitation. Share the link below, or cancel it first.");
  }

  const invite = await prisma.familyInvite.create({
    data: {
      familyId: familyId!,
      invitedById: me,
      email,
      relation,
      token: randomBytes(24).toString("base64url"),
      expiresAt: new Date(now.getTime() + INVITE_DAYS * 86400000),
    },
  });

  let emailed = false;
  if (email && mailAvailable()) {
    try {
      await sendFamilyInviteEmail(email, { inviter: inviter?.fullName || family!.owner.fullName, family: family!.name, relation, path: joinPath(invite.token) });
      emailed = true;
    } catch (error) {
      console.error("Family invite email failed:", error);
    }
  }
  res.status(201).json({ id: invite.id, joinPath: joinPath(invite.token), emailed, expiresAt: invite.expiresAt });
});

export const revokeFamilyInvite = handled(async (req, res) => {
  const me = userId(req);
  const updated = await prisma.familyInvite.updateMany({
    where: { id: text(req.params.inviteId, 80), status: "PENDING", OR: [{ family: { ownerId: me } }, { invitedById: me }] },
    data: { status: "REVOKED" },
  });
  if (!updated.count) fail(404, "INVITE_NOT_FOUND", "That invitation is no longer open.");
  res.json({ revoked: true });
});

async function openInvite(token: string) {
  const invite = await prisma.familyInvite.findUnique({
    where: { token },
    include: { family: { include: { owner: { select: { fullName: true } } } } },
  });
  if (!invite || invite.status !== "PENDING" || invite.expiresAt.getTime() <= Date.now()) return null;
  return invite;
}

export const previewFamilyInvite = handled(async (req, res) => {
  const invite = await openInvite(text(req.params.token, 80));
  if (!invite) fail(404, "INVITE_UNAVAILABLE", "This family invitation has expired or is no longer available.");
  res.json({
    familyName: invite!.family.name,
    inviterName: invite!.family.owner.fullName,
    relation: invite!.relation,
    expiresAt: invite!.expiresAt,
  });
});

export const acceptFamilyInvite = handled(async (req, res) => {
  const me = userId(req);
  const token = text(req.params.token, 80);
  const invite = await openInvite(token);
  if (!invite) fail(404, "INVITE_UNAVAILABLE", "This family invitation has expired or is no longer available.");
  if (invite!.family.ownerId === me) fail(409, "OWN_FAMILY", "This is your own family invitation.");
  const user = await prisma.user.findUnique({ where: { id: me }, select: { email: true } });
  if (invite!.email && user && normalizeEmail(user.email) !== invite!.email) {
    fail(403, "WRONG_ACCOUNT", "This invitation was sent to a different email address. Sign in with the invited email.");
  }
  if (await myFamilyId(me)) fail(409, "ALREADY_IN_FAMILY", "You are already part of a family. Leave it first to join another.");

  try {
    await prisma.$transaction(async (tx) => {
      const size = await tx.familyMember.count({ where: { familyId: invite!.familyId } });
      if (size >= MAX_FAMILY_SIZE) throw new FamilyError(409, "FAMILY_FULL", "This family is already full.");
      const claimed = await tx.familyInvite.updateMany({
        where: { id: invite!.id, status: "PENDING" },
        data: { status: "ACCEPTED", acceptedById: me, acceptedAt: new Date() },
      });
      if (!claimed.count) throw new FamilyError(409, "INVITE_UNAVAILABLE", "This invitation was just used.");
      await tx.familyMember.create({ data: { familyId: invite!.familyId, userId: me, relation: invite!.relation, role: "MEMBER" } });
      const joined = await tx.user.findUnique({ where: { id: me }, select: { fullName: true } });
      await tx.notification.create({
        data: {
          userId: invite!.family.ownerId,
          type: "INVITATION_RECEIVED",
          title: "Someone joined your family",
          message: `${joined?.fullName || "A member"} joined ${invite!.family.name}.`,
          entityType: "FAMILY",
          entityId: invite!.familyId,
        },
      });
    });
  } catch (error: any) {
    if (error?.code === "P2002") fail(409, "ALREADY_IN_FAMILY", "You are already part of a family.");
    throw error;
  }
  res.json({ family: await present((await loadFamily(invite!.familyId))!, me) });
});

export const removeFamilyMember = handled(async (req, res) => {
  const me = userId(req);
  const target = text(req.params.memberId, 80);
  const familyId = await myFamilyId(me);
  if (!familyId) fail(404, "NO_FAMILY", "You don't have a family.");
  const family = await prisma.family.findUnique({ where: { id: familyId! }, select: { ownerId: true } });
  if (target === family!.ownerId) fail(409, "OWNER_STAYS", "The person who created the family can't be removed. Delete the family instead.");
  if (target !== me && family!.ownerId !== me) fail(403, "OWNER_ONLY", "Only the person who created the family can remove others.");
  const removed = await prisma.familyMember.deleteMany({ where: { userId: target, familyId: familyId! } });
  if (!removed.count) fail(404, "MEMBER_NOT_FOUND", "That person isn't in your family.");
  res.json({ removed: true });
});

export const setMemberPermissions = handled(async (req, res) => {
  const me = userId(req);
  const target = text(req.params.memberId, 80);
  const familyId = await myFamilyId(me);
  if (!familyId) fail(404, "NO_FAMILY", "You don't have a family.");
  const family = await prisma.family.findUnique({ where: { id: familyId! }, select: { ownerId: true } });
  if (family!.ownerId !== me) fail(403, "OWNER_ONLY", "Only the person who created the family can change permissions.");
  if (target === me) fail(409, "OWNER_STAYS", "The person who created the family always has every permission.");
  const data: { canInvite?: boolean; canSendTokens?: boolean } = {};
  if (typeof req.body?.canInvite === "boolean") data.canInvite = req.body.canInvite;
  if (typeof req.body?.canSendTokens === "boolean") data.canSendTokens = req.body.canSendTokens;
  if (!Object.keys(data).length) fail(422, "NOTHING_TO_CHANGE", "Choose a permission to change.");
  const updated = await prisma.familyMember.updateMany({ where: { userId: target, familyId: familyId! }, data });
  if (!updated.count) fail(404, "MEMBER_NOT_FOUND", "That person isn't in your family.");
  res.json({ family: await present((await loadFamily(familyId!))!, me) });
});

export const sendFamilyTokens = handled(async (req, res) => {
  const me = userId(req);
  const familyId = await myFamilyId(me);
  if (!familyId) fail(404, "NO_FAMILY", "You don't have a family.");
  const family = await prisma.family.findUnique({ where: { id: familyId! }, select: { ownerId: true } });
  const membership = await prisma.familyMember.findUnique({ where: { userId: me }, select: { canSendTokens: true } });
  if (family!.ownerId !== me && !membership?.canSendTokens) {
    fail(403, "NOT_ALLOWED", "The person who created the family hasn't given you permission to send tokens.");
  }
  const to = text(req.body?.toUserId, 80);
  if (!to || to === me) fail(422, "INVALID_RECIPIENT", "Choose another person in your family.");
  const recipient = await prisma.familyMember.findFirst({ where: { userId: to, familyId: familyId! }, include: { user: { select: { fullName: true } } } });
  if (!recipient) fail(404, "MEMBER_NOT_FOUND", "That person isn't in your family.");

  const amount = tokenDecimal(req.body?.tokens, "Token amount");
  if (amount.gt(MAX_TRANSFER)) fail(422, "TOO_MANY_TOKENS", `You can send up to ${MAX_TRANSFER} tokens at a time.`);
  if (amount.decimalPlaces() > 2) fail(422, "INVALID_TOKEN_PRECISION", "Use at most 2 decimal places.");
  const note = text(req.body?.note, 140) || null;

  const blocked = await throttleBlocked(`family-send:${me}`, 30);
  if (blocked) fail(429, "TOO_MANY_TRANSFERS", "You have sent a lot of tokens in a short time. Please try again later.");
  await throttleRecord(`family-send:${me}`, 3600000);

  const sender = await prisma.user.findUnique({ where: { id: me }, select: { fullName: true } });
  const record = await prisma.$transaction(async (tx) => {
    const [first, second] = [me, to].sort();
    await tx.$queryRaw`SELECT "id" FROM "TokenWallet" WHERE "userId" IN (${first}, ${second}) ORDER BY "userId" FOR UPDATE`;
    const transfer = await tx.familyTransfer.create({ data: { familyId: familyId!, fromUserId: me, toUserId: to, amount, note } });
    await debitTokensInTransaction(tx, {
      userId: me,
      amount,
      featureKey: "FAMILY_TOKENS_SENT",
      referenceId: transfer.id,
      reason: `Sent to ${recipient!.user.fullName}`,
    });
    await creditTokensInTransaction(tx, {
      userId: to,
      amount,
      featureKey: "FAMILY_TOKENS_RECEIVED",
      referenceId: transfer.id,
      reason: `Received from ${sender?.fullName || "a family member"}`,
    });
    await tx.notification.create({
      data: {
        userId: to,
        type: "SESSION_PAYMENT",
        title: "You received tokens",
        message: `${sender?.fullName || "A family member"} sent you ${tokenNumber(amount)} token${amount.eq(1) ? "" : "s"}${note ? `: ${note}` : "."}`,
        entityType: "FAMILY",
        entityId: familyId!,
      },
    });
    return transfer;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

  res.status(201).json({ id: record.id, family: await present((await loadFamily(familyId!))!, me) });
});

export const getReceivedTokens = handled(async (req, res) => {
  const me = userId(req);
  const since = new Date(Date.now() - 14 * 86400000);
  const rows = await prisma.familyTransfer.findMany({
    where: { toUserId: me, createdAt: { gte: since } },
    orderBy: { createdAt: "desc" },
    take: 5,
  });
  const senders = await prisma.user.findMany({
    where: { id: { in: [...new Set(rows.map((row) => row.fromUserId))] } },
    select: { id: true, fullName: true },
  });
  const names = new Map(senders.map((user) => [user.id, user.fullName]));
  res.json({
    received: rows.map((row) => ({
      id: row.id,
      from: names.get(row.fromUserId) || "A family member",
      tokens: tokenNumber(row.amount),
      note: row.note,
      createdAt: row.createdAt,
    })),
  });
});
