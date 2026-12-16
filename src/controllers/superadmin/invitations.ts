import { randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../../services/platform.service";
import { audit } from "../../services/records";
import { handled } from "../../utils/handled";
import { mailAvailable, sendPlatformInviteEmail } from "../../utils/mailer";
import { DAY, fail, found, need, needEmail, oneOf, optionalOf, pageOf, paging, searchTerm, text } from "./shared";

const INVITE_DAYS = 14;
const TYPES = ["USER", "FAMILY", "PRACTITIONER", "RESORT"] as const;
const STATUSES = ["PENDING", "ACCEPTED", "EXPIRED", "CANCELLED"] as const;

const stored = (type: (typeof TYPES)[number]) => (type === "USER" ? "SEAFARER" : type);
const shown = (kind: string) => (kind === "SEAFARER" || kind === "BULK" ? "USER" : kind);

export function invitationStatus(row: { status: string; cancelledAt: Date | null; expiresAt: Date | null; createdAt: Date }) {
  if (row.status === "ACCEPTED") return "ACCEPTED";
  if (row.status === "CANCELLED" || row.cancelledAt) return "CANCELLED";
  const expires = row.expiresAt ?? new Date(row.createdAt.getTime() + INVITE_DAYS * DAY);
  return expires.getTime() < Date.now() ? "EXPIRED" : "PENDING";
}

const present = (row: Prisma.MarketplaceInvitationGetPayload<{}>) => ({
  id: row.id,
  recipientName: row.recipientName,
  recipientEmail: row.recipientEmail,
  invitedAs: shown(row.kind),
  status: invitationStatus(row),
  sentOn: row.lastSentAt ?? row.createdAt,
  createdAt: row.createdAt,
  expiresAt: row.expiresAt,
  openedAt: row.openedAt,
  emailOpened: Boolean(row.openedAt),
  acceptedAt: row.acceptedAt,
  cancelledAt: row.cancelledAt,
  message: row.message,
});

const statusWhere = (status: (typeof STATUSES)[number]): Prisma.MarketplaceInvitationWhereInput => {
  const now = new Date();
  if (status === "ACCEPTED" || status === "CANCELLED") return { status };
  return { status: "PREPARED", expiresAt: status === "PENDING" ? { gte: now } : { lt: now } };
};

export const listInvitations = handled(async (req, res) => {
  const { page, limit, skip, take } = paging(req.query);
  const q = searchTerm(req.query);
  const type = optionalOf(req.query.type, TYPES);
  const status = optionalOf(req.query.status, STATUSES);
  const base: Prisma.MarketplaceInvitationWhereInput = { adminManaged: true };
  const where: Prisma.MarketplaceInvitationWhereInput = {
    AND: [base, q ? { OR: [{ recipientName: q }, { recipientEmail: q }] } : {}, type ? { kind: stored(type) } : {}, status ? statusWhere(status) : {}],
  };
  const [rows, total, all, pending, accepted] = await Promise.all([
    prisma.marketplaceInvitation.findMany({ where, skip, take, orderBy: { createdAt: "desc" } }),
    prisma.marketplaceInvitation.count({ where }),
    prisma.marketplaceInvitation.count({ where: base }),
    prisma.marketplaceInvitation.count({ where: { AND: [base, statusWhere("PENDING")] } }),
    prisma.marketplaceInvitation.count({ where: { AND: [base, statusWhere("ACCEPTED")] } }),
  ]);
  res.json({ ...pageOf(rows.map(present), total, page, limit), stats: { total: all, pending, accepted } });
});

async function managed(id: string) {
  return found(await prisma.marketplaceInvitation.findFirst({ where: { id, adminManaged: true } }), "Invitation");
}

export const getInvitation = handled(async (req, res) => {
  const row = await managed(String(req.params.id));
  res.json({ record: present(row) });
});

async function deliver(row: { id: string; recipientEmail: string | null; recipientName: string | null; kind: string; message: string; inviteToken: string }) {
  if (!mailAvailable() || !row.recipientEmail) return false;
  try {
    await sendPlatformInviteEmail(row.recipientEmail, {
      name: row.recipientName || "there",
      invitedAs: shown(row.kind),
      message: row.message,
      token: row.inviteToken,
      days: INVITE_DAYS,
    });
    return true;
  } catch (error) {
    console.error("invitation email:", error);
    return false;
  }
}

export const sendInvitation = handled(async (req, res) => {
  const type = oneOf(req.body?.invitedAs, TYPES, "Invite as");
  const recipientName = need(req.body?.name, "Name", 100);
  const email = needEmail(req.body?.email);
  const message = text(req.body?.message, 3000);
  if (await prisma.user.findFirst({ where: { email: { equals: email, mode: "insensitive" } }, select: { id: true } })) {
    fail(409, "ALREADY_MEMBER", "This email already has an Anandüm account.");
  }
  const open = await prisma.marketplaceInvitation.findFirst({ where: { AND: [{ adminManaged: true, recipientEmail: email }, statusWhere("PENDING")] }, select: { id: true } });
  if (open) fail(409, "ALREADY_INVITED", "A pending invitation already exists for this email. Resend it instead.", { invitationId: open!.id });

  const row = await prisma.marketplaceInvitation.create({
    data: {
      senderId: req.user!.userId, inviteToken: randomBytes(24).toString("base64url"), kind: stored(type), channel: "EMAIL",
      recipientName, recipientEmail: email, tone: "PROFESSIONAL", message, status: "PREPARED", adminManaged: true,
      expiresAt: new Date(Date.now() + INVITE_DAYS * DAY), lastSentAt: new Date(),
    },
  });
  await audit(prisma, { actorId: req.user!.userId, action: "INVITATION_SENT", targetType: "INVITATION", targetId: row.id, reason: "Sent by super admin", after: { email, invitedAs: type } });
  const emailSent = await deliver(row);
  res.status(201).json({ record: present(row), emailSent, signupPath: `/signup?ref=${encodeURIComponent(row.inviteToken)}` });
});

export const resendInvitation = handled(async (req, res) => {
  const current = await managed(String(req.params.id));
  const status = invitationStatus(current);
  if (status !== "PENDING" && status !== "EXPIRED") fail(409, "CANNOT_RESEND", `This invitation is ${status.toLowerCase()}.`);
  if (current.lastSentAt && Date.now() - current.lastSentAt.getTime() < 60000) fail(429, "JUST_SENT", "This invitation was just sent. Please wait a minute.");
  const row = await prisma.marketplaceInvitation.update({ where: { id: current.id }, data: { expiresAt: new Date(Date.now() + INVITE_DAYS * DAY), lastSentAt: new Date() } });
  await audit(prisma, { actorId: req.user!.userId, action: "INVITATION_RESENT", targetType: "INVITATION", targetId: row.id, reason: "Resent by super admin" });
  const emailSent = await deliver(row);
  res.json({ record: present(row), emailSent, signupPath: `/signup?ref=${encodeURIComponent(row.inviteToken)}` });
});

export const cancelInvitation = handled(async (req, res) => {
  const current = await managed(String(req.params.id));
  const changed = await prisma.marketplaceInvitation.updateMany({ where: { id: current.id, status: "PREPARED" }, data: { status: "CANCELLED", cancelledAt: new Date() } });
  if (!changed.count) fail(409, "CANNOT_CANCEL", `This invitation is ${invitationStatus(current).toLowerCase()}.`);
  await audit(prisma, { actorId: req.user!.userId, action: "INVITATION_CANCELLED", targetType: "INVITATION", targetId: current.id, reason: "Cancelled by super admin" });
  res.json({ record: present(await managed(current.id)) });
});
