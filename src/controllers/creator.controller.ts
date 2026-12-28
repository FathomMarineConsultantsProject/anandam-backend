import { randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import { throttleBlocked, throttleRecord } from "../services/authSecurity";
import {
  categoryOf, CONTENT_TYPES, CREATOR_ABOUT_MAX, CREATOR_ACHIEVEMENTS_MAX, CREATOR_BIO_MAX, CREATOR_BULK_MAX, CREATOR_CATEGORIES, CREATOR_EXPERTISE_MAX, CREATOR_EXTRA_LINKS_MAX,
  CREATOR_FEATURED_MAX, CREATOR_GALLERY_MAX, CREATOR_INVITE_DAYS, CREATOR_INVITES_PER_DAY, CREATOR_NOTE_MAX, CREATOR_TITLE_MAX, creatorCardSelect, creatorDetailInclude,
  creatorGaps, creatorSelect, experienceOf, EXPERIENCE_RANGES, extraLinksOf, GALLERY_MAX_BYTES, CREATOR_PHOTO_MAX_BYTES, phoneOf, defaultInviteImage, greetingName, imageOf, INVITE_TEMPLATES, inviteBase, inviteLink, renderInvite, templateOf, toCreatorCard, toCreatorProfile,
  urlField,
} from "../services/creator.service";
import { prisma } from "../services/platform.service";
import { audit } from "../services/records";
import { handled } from "../utils/handled";
import { mailAvailable, sendCreatorInviteEmail } from "../utils/mailer";
import { invitationStatus } from "./superadmin/invitations";
import { DAY, EMAIL_RE, fail, found, pageOf, paging, text } from "./superadmin/shared";

const me = (req: any): string => req.user?.userId;
const LIST_VISIBLE: Prisma.PractitionerProfileWhereInput = {
  isCreator: true,
  approvalStatus: "APPROVED",
  isVisible: true,
  onboardingCompleted: true,
  user: { role: "PRACTITIONER", status: "ACTIVE" },
};

const clean = (value: unknown, max: number) => text(value, max).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");

export const creatorCategories = handled(async (_req, res) => {
  const grouped = await prisma.practitionerProfile.groupBy({ by: ["creatorCategory"], where: LIST_VISIBLE, _count: { _all: true } });
  const counts = new Map(grouped.map((row) => [row.creatorCategory, row._count._all]));
  res.json({ categories: CREATOR_CATEGORIES.map((name) => ({ name, creators: counts.get(name) ?? 0 })) });
});

export const listCreators = handled(async (req, res) => {
  const { page, limit, skip, take } = paging(req.query, 12);
  const q = clean(req.query.q, 100);
  const categoryRaw = clean(req.query.category, 40);
  const category = categoryRaw ? categoryOf(categoryRaw) : null;
  if (categoryRaw && !category) fail(422, "INVALID_CATEGORY", `Category must be one of ${CREATOR_CATEGORIES.join(", ")}.`);
  const contains = { contains: q, mode: "insensitive" as const };
  const where: Prisma.PractitionerProfileWhereInput = {
    AND: [
      LIST_VISIBLE,
      category ? { creatorCategory: category } : {},
      q ? { OR: [{ user: { fullName: contains } }, { shortBio: contains }, { professionalTitle: contains }, { creatorCategory: contains }, { location: contains }, { expertise: { has: q } }] } : {},
    ],
  };
  const [rows, total] = await Promise.all([
    prisma.practitionerProfile.findMany({ where, skip, take, select: creatorCardSelect, orderBy: [{ creatorPublishedAt: "desc" }, { id: "asc" }] }),
    prisma.practitionerProfile.count({ where }),
  ]);
  res.json(pageOf(rows.map(toCreatorCard), total, page, limit));
});

export const getCreator = handled(async (req, res) => {
  const slug = clean(req.params.slug, 120);
  const row = found(await prisma.practitionerProfile.findFirst({ where: { AND: [LIST_VISIBLE, { slug }] }, select: creatorSelect }), "Creator");
  res.json({ record: toCreatorProfile(row) });
});

export const inviteOptions = handled(async (_req, res) => {
  res.json({
    templates: INVITE_TEMPLATES.map(({ key, name, subject, paragraphs }) => ({ key, name, subject, paragraphs })),
    imageUrl: defaultInviteImage(),
    limits: { bulkMax: CREATOR_BULK_MAX, noteMax: CREATOR_NOTE_MAX, perDay: CREATOR_INVITES_PER_DAY, expiryDays: CREATOR_INVITE_DAYS },
    linkBase: inviteBase(),
    emailConfigured: mailAvailable(),
  });
});

type Recipient = { email: string; name: string | null };

function recipientsOf(body: any): Recipient[] {
  const raw: unknown[] = Array.isArray(body?.recipients) ? body.recipients : Array.isArray(body?.emails) ? body.emails : [];
  if (raw.length < 1) fail(422, "NO_RECIPIENTS", "Add at least one email address.");
  if (raw.length > CREATOR_BULK_MAX) fail(422, "BULK_LIMIT", `You can invite up to ${CREATOR_BULK_MAX} creators at a time.`);
  const seen = new Set<string>();
  const list: Recipient[] = [];
  for (const item of raw) {
    const entry: any = typeof item === "string" ? { email: item } : item;
    const email = clean(entry?.email, 254).toLowerCase();
    if (!EMAIL_RE.test(email)) fail(422, "INVALID_EMAIL", `${email || "An entry"} is not a valid email address.`);
    if (seen.has(email)) continue;
    seen.add(email);
    list.push({ email, name: clean(entry?.name, 100) || null });
  }
  return list;
}

function modeCheck(body: any, count: number) {
  const mode = String(body?.mode ?? "").trim().toUpperCase();
  if (mode === "SINGLE" && count !== 1) fail(422, "SINGLE_ONLY", "A single invitation takes exactly one email address.");
  if (mode === "BULK" && count < 2) fail(422, "BULK_NEEDS_MANY", "Add at least two email addresses for a bulk invitation.");
  if (mode && mode !== "SINGLE" && mode !== "BULK") fail(422, "INVALID_MODE", "Invitation type must be SINGLE or BULK.");
}

function templateFrom(body: any) {
  return found(templateOf(body?.templateKey), "Email template");
}

export const previewInvite = handled(async (req, res) => {
  const template = templateFrom(req.body);
  const note = clean(req.body?.note, CREATOR_NOTE_MAX);
  const list = recipientsOf(req.body);
  modeCheck(req.body, list.length);
  const previews = list.map((entry) => {
    const who = greetingName(entry.name, entry.email);
    return { email: entry.email, name: who.name, nameSource: who.source, ...renderInvite(template, who.name, note) };
  });
  res.json({ templateKey: template.key, imageUrl: imageOf(req.body?.imageUrl) ?? defaultInviteImage(), previews });
});

export const sendCreatorInvites = handled(async (req, res) => {
  const sender = me(req);
  const template = templateFrom(req.body);
  const note = clean(req.body?.note, CREATOR_NOTE_MAX);
  const list = recipientsOf(req.body);
  modeCheck(req.body, list.length);
  const imageUrl = imageOf(req.body?.imageUrl) ?? defaultInviteImage();
  const user = found(await prisma.user.findUnique({ where: { id: sender }, select: { id: true, email: true, fullName: true } }), "Account");
  if (list.some((entry) => entry.email === user.email.toLowerCase())) fail(422, "SELF_INVITE", "Remove your own email address from the list.");

  if (await throttleBlocked(`creator-invite:${sender}`, 30)) fail(429, "TOO_MANY_INVITES", "You have sent a lot of invitations in a short time. Please try again later.");
  const since = new Date(Date.now() - DAY);
  const used = await prisma.marketplaceInvitation.count({ where: { senderId: sender, createdAt: { gte: since }, kind: { not: "PERSONAL_LINK" } } });
  if (used + list.length > CREATOR_INVITES_PER_DAY) fail(429, "INVITATION_LIMIT", `Limit of ${CREATOR_INVITES_PER_DAY} invitations in 24 hours reached. Please try again later.`);
  await throttleRecord(`creator-invite:${sender}`, 3600000);

  const emails = list.map((entry) => entry.email);
  const existing = await prisma.user.findMany({ where: { OR: emails.map((email) => ({ email: { equals: email, mode: "insensitive" as const } })) }, select: { email: true } });
  const members = new Set(existing.map((row) => row.email.toLowerCase()));
  const now = new Date();
  const open = await prisma.marketplaceInvitation.findMany({
    where: { senderId: sender, kind: "CREATOR", status: "PREPARED", recipientEmail: { in: emails }, OR: [{ expiresAt: null }, { expiresAt: { gte: now } }] },
    select: { recipientEmail: true },
  });
  const pending = new Set(open.map((row) => (row.recipientEmail ?? "").toLowerCase()));

  const results: any[] = [];
  const todo: { entry: Recipient; who: ReturnType<typeof greetingName>; id: string; token: string }[] = [];
  for (const entry of list) {
    const who = greetingName(entry.name, entry.email);
    if (members.has(entry.email)) results.push({ email: entry.email, name: who.name, status: "UNAVAILABLE", message: "This address can't be invited." });
    else if (pending.has(entry.email)) results.push({ email: entry.email, name: who.name, status: "ALREADY_INVITED", message: "You already have an open invitation for this address." });
    else todo.push({ entry, who, id: randomBytes(16).toString("hex"), token: randomBytes(24).toString("base64url") });
  }

  if (todo.length) {
    const expiresAt = new Date(Date.now() + CREATOR_INVITE_DAYS * DAY);
    const stamp = Date.now();
    await prisma.marketplaceInvitation.createMany({
      data: todo.map((item, index) => ({
        id: item.id, senderId: sender, inviteToken: item.token, kind: "CREATOR", channel: "EMAIL", recipientName: item.who.name, recipientEmail: item.entry.email, tone: "WARM",
        message: note || template.paragraphs[0], status: "PREPARED", expiresAt, templateKey: template.key, imageUrl, createdAt: new Date(stamp + index), updatedAt: new Date(stamp + index),
      })),
    });
    const configured = mailAvailable();
    for (let start = 0; start < todo.length; start += 5) {
      await Promise.all(
        todo.slice(start, start + 5).map(async (item) => {
          const link = inviteLink(item.token);
          const base = { email: item.entry.email, name: item.who.name, nameSource: item.who.source, invitationId: item.id };
          if (!configured) {
            results.push({ ...base, status: "NOT_SENT", message: "Email is not set up, share the link yourself.", link });
            return;
          }
          const mail = renderInvite(template, item.who.name, note);
          try {
            await sendCreatorInviteEmail(item.entry.email, { ...mail, templateKey: template.key, link, token: item.token, days: CREATOR_INVITE_DAYS, imageUrl, sender: user.fullName });
            await prisma.marketplaceInvitation.update({ where: { id: item.id }, data: { lastSentAt: new Date() } });
            results.push({ ...base, status: "SENT" });
          } catch (error) {
            console.error("creator invite email:", error);
            results.push({ ...base, status: "NOT_SENT", message: "The email could not be sent. You can resend it.", link });
          }
        }),
      );
    }
    await audit(prisma, { actorId: sender, action: "CREATOR_INVITES_SENT", targetType: "INVITATION", targetId: todo[0].id, reason: `${todo.length} creator invitation(s)`, after: { count: todo.length, templateKey: template.key } });
  }

  const order = new Map(emails.map((email, index) => [email, index]));
  results.sort((a, b) => (order.get(a.email) ?? 0) - (order.get(b.email) ?? 0));
  const sent = results.filter((row) => row.status === "SENT").length;
  res.status(201).json({ total: list.length, sent, notSent: results.filter((row) => row.status === "NOT_SENT").length, skipped: results.filter((row) => row.status === "ALREADY_INVITED" || row.status === "UNAVAILABLE").length, results });
});

const presentInvite = (row: any) => ({
  id: row.id,
  name: row.recipientName,
  email: row.recipientEmail,
  templateKey: row.templateKey,
  status: invitationStatus(row),
  sentOn: row.lastSentAt ?? row.createdAt,
  expiresAt: row.expiresAt,
  opened: Boolean(row.openedAt),
  openedAt: row.openedAt,
  acceptedAt: row.acceptedAt,
});

export const myCreatorInvites = handled(async (req, res) => {
  const { page, limit, skip, take } = paging(req.query);
  const where: Prisma.MarketplaceInvitationWhereInput = { senderId: me(req), kind: "CREATOR" };
  const [rows, total, accepted] = await Promise.all([
    prisma.marketplaceInvitation.findMany({ where, skip, take, orderBy: { createdAt: "desc" } }),
    prisma.marketplaceInvitation.count({ where }),
    prisma.marketplaceInvitation.count({ where: { ...where, status: "ACCEPTED" } }),
  ]);
  res.json({ ...pageOf(rows.map(presentInvite), total, page, limit), stats: { total, accepted } });
});

async function ownInvite(req: any) {
  return found(await prisma.marketplaceInvitation.findFirst({ where: { id: clean(req.params.id, 80), senderId: me(req), kind: "CREATOR" } }), "Invitation");
}

export const resendCreatorInvite = handled(async (req, res) => {
  const current = await ownInvite(req);
  const status = invitationStatus(current);
  if (status !== "PENDING" && status !== "EXPIRED") fail(409, "CANNOT_RESEND", `This invitation is ${status.toLowerCase()}.`);
  if (current.lastSentAt && Date.now() - current.lastSentAt.getTime() < 60000) fail(429, "JUST_SENT", "This invitation was just sent. Please wait a minute.");
  const template = templateOf(current.templateKey) ?? INVITE_TEMPLATES[0];
  const user = found(await prisma.user.findUnique({ where: { id: me(req) }, select: { fullName: true } }), "Account");
  const row = await prisma.marketplaceInvitation.update({ where: { id: current.id }, data: { expiresAt: new Date(Date.now() + CREATOR_INVITE_DAYS * DAY), lastSentAt: new Date() } });
  let emailSent = false;
  if (mailAvailable() && row.recipientEmail) {
    try {
      const mail = renderInvite(template, row.recipientName || "there", row.message && !template.paragraphs.includes(row.message) ? row.message : "");
      await sendCreatorInviteEmail(row.recipientEmail, { ...mail, templateKey: template.key, link: inviteLink(row.inviteToken), token: row.inviteToken, days: CREATOR_INVITE_DAYS, imageUrl: row.imageUrl, sender: user.fullName });
      emailSent = true;
    } catch (error) {
      console.error("creator invite resend:", error);
    }
  }
  res.json({ record: presentInvite(row), emailSent, link: emailSent ? undefined : inviteLink(row.inviteToken) });
});

export const cancelCreatorInvite = handled(async (req, res) => {
  const current = await ownInvite(req);
  const changed = await prisma.marketplaceInvitation.updateMany({ where: { id: current.id, status: "PREPARED" }, data: { status: "CANCELLED", cancelledAt: new Date() } });
  if (!changed.count) fail(409, "CANNOT_CANCEL", `This invitation is ${invitationStatus(current).toLowerCase()}.`);
  res.json({ record: presentInvite(await ownInvite(req)) });
});

export const creatorInviteByToken = handled(async (req, res) => {
  const token = clean(req.params.token, 80);
  const row = found(await prisma.marketplaceInvitation.findFirst({ where: { inviteToken: token, kind: "CREATOR" }, include: { sender: { select: { fullName: true } } } }), "Invitation");
  const status = invitationStatus(row);
  res.json({
    valid: status === "PENDING",
    status,
    name: row.recipientName,
    email: row.recipientEmail,
    invitedBy: row.sender.fullName,
    accountType: "PRACTITIONER",
    creator: true,
    expiresAt: row.expiresAt,
  });
});

export async function ownCreator(req: any) {
  const profile = await prisma.practitionerProfile.findUnique({ where: { userId: me(req) }, include: { ...creatorDetailInclude, user: { select: { fullName: true, email: true, avatarMode: true, avatarId: true, role: true } } } });
  if (!profile || !profile.isCreator || profile.user.role !== "PRACTITIONER") fail(403, "NOT_A_CREATOR", "This account is not a creator.");
  return profile!;
}

export function shape(profile: any) {
  const gaps = creatorGaps(profile, profile.user);
  return {
    record: {
      ...toCreatorProfile({ ...profile, user: profile.user }),
      status: profile.approvalStatus,
      published: profile.onboardingCompleted && profile.approvalStatus === "APPROVED",
      visible: profile.isVisible,
      onboardingStep: profile.onboardingStep,
      email: profile.user.email,
      phone: profile.creatorPhone ?? null,
    },
    missing: gaps,
    ready: gaps.length === 0,
    categories: CREATOR_CATEGORIES,
    options: {
      categories: CREATOR_CATEGORIES,
      experienceRanges: EXPERIENCE_RANGES,
      contentTypes: CONTENT_TYPES,
      limits: {
        expertise: CREATOR_EXPERTISE_MAX, extraLinks: CREATOR_EXTRA_LINKS_MAX, featuredContent: CREATOR_FEATURED_MAX, galleryPhotos: CREATOR_GALLERY_MAX,
        achievements: CREATOR_ACHIEVEMENTS_MAX, title: CREATOR_TITLE_MAX, about: CREATOR_ABOUT_MAX, profilePhotoBytes: CREATOR_PHOTO_MAX_BYTES, galleryPhotoBytes: GALLERY_MAX_BYTES,
      },
    },
  };
}

export const myCreator = handled(async (req, res) => {
  res.json(shape(await ownCreator(req)));
});

function listOf(value: unknown, label: string, max: number, each: number) {
  if (!Array.isArray(value)) return fail(422, "INVALID_LIST", `${label} must be a list.`);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    const entry = clean(item, each);
    if (entry && !seen.has(entry.toLowerCase())) {
      seen.add(entry.toLowerCase());
      out.push(entry);
    }
  }
  if (out.length > max) fail(422, "TOO_MANY", `${label} can have at most ${max} entries.`);
  return out;
}

const LINKS: [string, string][] = [
  ["instagramUrl", "Instagram"], ["youtubeUrl", "YouTube"], ["facebookUrl", "Facebook"], ["tiktokUrl", "TikTok"], ["linkedinUrl", "LinkedIn"], ["websiteUrl", "Website"], ["portfolioUrl", "Portfolio"],
];

export const saveMyCreator = handled(async (req, res) => {
  const current = await ownCreator(req);
  const body: any = req.body || {};
  const data: Prisma.PractitionerProfileUpdateInput = {};
  let fullName: string | undefined;
  let step = current.onboardingStep;
  if (body.fullName !== undefined) {
    fullName = clean(body.fullName, 100);
    if (fullName.length < 2) fail(422, "INVALID_NAME", "Enter your full name.");
    step = Math.max(step, 1);
  }
  if (body.phone !== undefined) {
    const phone = phoneOf(body.phone);
    if (!phone) fail(422, "INVALID_PHONE", "Enter a valid phone number, for example +91 98765 43210.");
    data.creatorPhone = phone;
    step = Math.max(step, 1);
  }
  if (body.location !== undefined) {
    data.location = clean(body.location, 120) || null;
    step = Math.max(step, 1);
  }
  if (body.languages !== undefined) {
    data.languages = listOf(body.languages, "Languages", 10, 40);
    step = Math.max(step, 1);
  }
  if (body.about !== undefined) {
    const about = clean(body.about, CREATOR_ABOUT_MAX);
    data.about = about || null;
    data.shortBio = about ? about.slice(0, CREATOR_BIO_MAX) : null;
    step = Math.max(step, 1);
  }
  if (body.creatorCategory !== undefined) {
    const category = categoryOf(body.creatorCategory);
    if (!category) fail(422, "INVALID_CATEGORY", `Category must be one of ${CREATOR_CATEGORIES.join(", ")}.`);
    data.creatorCategory = category;
    step = Math.max(step, 2);
  }
  if (body.title !== undefined) {
    data.professionalTitle = clean(body.title, CREATOR_TITLE_MAX) || null;
    step = Math.max(step, 2);
  }
  if (body.expertise !== undefined) {
    data.expertise = listOf(body.expertise, "Expertise", CREATOR_EXPERTISE_MAX, 60);
    step = Math.max(step, 2);
  }
  if (body.experience !== undefined) {
    if (body.experience === null || String(body.experience).trim() === "") data.experienceRange = null;
    else {
      const range = experienceOf(body.experience);
      if (!range) fail(422, "INVALID_EXPERIENCE", `Years of experience must be one of ${EXPERIENCE_RANGES.join(", ")}.`);
      data.experienceRange = range;
    }
    step = Math.max(step, 2);
  }
  for (const [field, label] of LINKS) {
    if (body[field] === undefined) continue;
    try {
      (data as any)[field] = urlField(body[field], label);
    } catch (error: any) {
      fail(422, "INVALID_LINK", error.message);
    }
    step = Math.max(step, 3);
  }
  if (body.extraLinks !== undefined) {
    if (!Array.isArray(body.extraLinks)) fail(422, "INVALID_LIST", "extraLinks must be a list.");
    if (body.extraLinks.length > CREATOR_EXTRA_LINKS_MAX) fail(422, "TOO_MANY", `You can add at most ${CREATOR_EXTRA_LINKS_MAX} extra links.`);
    data.extraLinks = body.extraLinks.map((item: any) => {
      const label = clean(item?.label, 40);
      let url: string | null | undefined;
      try {
        url = urlField(item?.url, label || "Link");
      } catch (error: any) {
        fail(422, "INVALID_LINK", error.message);
      }
      if (!label || !url) fail(422, "INVALID_LINK", "Each extra link needs a name and a valid web address.");
      return { label, url };
    });
    step = Math.max(step, 3);
  }
  if (!Object.keys(data).length && fullName === undefined) fail(422, "NOTHING_TO_SAVE", "Nothing to save.");

  const merged = { ...current, ...(data as any) };
  if (current.onboardingCompleted && current.approvalStatus === "APPROVED") {
    const gaps = creatorGaps(merged, { fullName: fullName ?? current.user.fullName, avatarMode: current.user.avatarMode });
    if (gaps.length) fail(422, "PROFILE_INCOMPLETE", "A published profile needs these fields filled in.", { missing: gaps });
  }
  await prisma.$transaction(async (tx) => {
    if (fullName !== undefined) await tx.user.update({ where: { id: current.userId }, data: { fullName } });
    await tx.practitionerProfile.update({ where: { id: current.id }, data: { ...data, onboardingStep: Math.max(step, current.onboardingStep) } });
  });
  res.json(shape(await ownCreator(req)));
});

export const publishMyCreator = handled(async (req, res) => {
  const current = await ownCreator(req);
  if (current.approvalStatus === "SUSPENDED") fail(403, "PROFILE_SUSPENDED", "Your profile is suspended. Contact Anandüm.");
  if (current.approvalStatus === "REJECTED") fail(403, "PROFILE_REJECTED", "Your profile was removed. Contact Anandüm.");
  const gaps = creatorGaps(current, current.user);
  if (gaps.length) fail(422, "PROFILE_INCOMPLETE", "Complete these before publishing.", { missing: gaps });
  const now = new Date();
  await prisma.practitionerProfile.update({
    where: { id: current.id },
    data: {
      onboardingStep: 5, onboardingCompleted: true, approvalStatus: "APPROVED", isVisible: true,
      approvedAt: current.approvedAt ?? now, submittedAt: current.submittedAt ?? now, creatorPublishedAt: current.creatorPublishedAt ?? now, rejectionReason: null,
    },
  });
  await audit(prisma, { actorId: current.userId, action: "CREATOR_PUBLISHED", targetType: "CREATOR", targetId: current.id, reason: "Creator completed onboarding" });
  res.json(shape(await ownCreator(req)));
});

export const setMyCreatorVisibility = handled(async (req, res) => {
  const current = await ownCreator(req);
  if (typeof req.body?.visible !== "boolean") fail(422, "INVALID_VISIBLE", "visible must be true or false.");
  if (current.approvalStatus !== "APPROVED" || !current.onboardingCompleted) fail(409, "NOT_PUBLISHED", "Publish your profile first.");
  await prisma.practitionerProfile.update({ where: { id: current.id }, data: { isVisible: req.body.visible } });
  res.json(shape(await ownCreator(req)));
});
