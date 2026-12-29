import { randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import { creatorStoreId, inspectCreatorBlob } from "./creatorBlob";
import { prisma } from "./platform.service";
import { fail, text } from "../controllers/superadmin/shared";

export const STORY_TOPICS = [
  "A port I'll never forget",
  "The night watch that changed me",
  "What I miss most",
  "Advice for a first contract",
  "Life at home",
];
export const STORY_AUDIENCES = ["EVERYONE", "MY_CREW", "MY_FAMILY"] as const;
export const DEFAULT_CONTEST_CATEGORIES = ["Light on the water", "Life on board", "Ports at night", "Home and family", "Other"];
export const COMMUNITY_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];
export const STORY_PHOTO_MAX_BYTES = 5 * 1024 * 1024;
export const ENTRY_PHOTO_MAX_BYTES = 10 * 1024 * 1024;
export const STORY_TITLE_MAX = 150;
export const STORY_BODY_MIN = 20;
export const STORY_BODY_MAX = 10000;
export const WISH_MESSAGE_MAX = 200;

export const clean = (value: unknown, max: number) => text(value, max).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");

export const safeFileName = (value: string) => value.trim().replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/-+/g, "-").slice(0, 80) || "photo";

export const uploadPrefix = (purpose: string, userId: string) => `community/${purpose === "ENTRY" ? "entries" : "stories"}/${userId}/`;

export function requireStore() {
  const storeId = creatorStoreId();
  if (!storeId) fail(503, "STORAGE_UNAVAILABLE", "Photo uploads are not available right now.");
  return storeId as string;
}

export async function verifiedPhoto(userId: string, purpose: "ENTRY" | "STORY", value: unknown, maxBytes: number) {
  const pathname = clean(value, 400);
  const prefix = uploadPrefix(purpose, userId);
  if (!pathname.startsWith(prefix) || !/^[0-9a-f]{24}-[a-zA-Z0-9._-]{1,80}$/.test(pathname.slice(prefix.length))) {
    return fail(403, "NOT_YOURS", "That photo was not uploaded from your account.");
  }
  let meta;
  try {
    meta = await inspectCreatorBlob(requireStore(), pathname);
  } catch {
    return fail(404, "UPLOAD_NOT_FOUND", "The photo upload was not found. Upload it again.");
  }
  if (!COMMUNITY_IMAGE_TYPES.includes(meta.contentType) || meta.size < 1 || meta.size > maxBytes) {
    return fail(422, "IMAGE_INVALID", "The uploaded photo is not a valid JPG, PNG or WebP image within the size limit.");
  }
  return { url: meta.url, pathname: meta.pathname };
}

export const newPathname = (purpose: string, userId: string, fileName: string) =>
  `${uploadPrefix(purpose, userId)}${randomBytes(12).toString("hex")}-${safeFileName(fileName)}`;

export const audienceOf = (value: unknown) => {
  const audience = String(value ?? "EVERYONE").trim().toUpperCase().replace(/[\s-]+/g, "_");
  return (STORY_AUDIENCES as readonly string[]).includes(audience) ? audience : null;
};

export async function circleOf(userId: string) {
  const [user, member, owned] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { fullName: true, companyId: true } }),
    prisma.familyMember.findUnique({ where: { userId }, select: { familyId: true } }),
    prisma.family.findFirst({ where: { ownerId: userId }, select: { id: true } }),
  ]);
  return { name: user?.fullName ?? "", companyId: user?.companyId ?? null, familyId: member?.familyId ?? owned?.id ?? null };
}

export type Circle = Awaited<ReturnType<typeof circleOf>>;

export function visibleStories(userId: string, circle: Circle): Prisma.CommunityStoryWhereInput {
  const options: Prisma.CommunityStoryWhereInput[] = [{ audience: "EVERYONE" }, { authorId: userId }];
  if (circle.companyId) options.push({ audience: "MY_CREW", circleId: circle.companyId });
  if (circle.familyId) options.push({ audience: "MY_FAMILY", circleId: circle.familyId });
  return { OR: options };
}

export const readMinutes = (body: string) => Math.max(1, Math.ceil(body.split(/\s+/).filter(Boolean).length / 200));

export const excerptOf = (body: string) => {
  const flat = body.replace(/\s+/g, " ").trim();
  return flat.length > 180 ? `${flat.slice(0, 177).trimEnd()}...` : flat;
};

export function storyView(row: any, userId: string, full: boolean) {
  const mine = row.authorId === userId;
  const likedBy: string[] = row.likedBy ?? [];
  return {
    id: row.id,
    title: row.title,
    topic: row.topic,
    excerpt: excerptOf(row.body),
    ...(full ? { body: row.body } : {}),
    photoUrl: row.photoUrl,
    audience: row.audience,
    anonymous: row.anonymous,
    author: { name: row.anonymous ? "Anonymous" : row.authorName },
    ...(mine ? { authorName: row.authorName } : {}),
    readMinutes: readMinutes(row.body),
    likesCount: likedBy.length,
    likedByMe: likedBy.includes(userId),
    isMine: mine,
    ...(mine && row.shareToken ? { shareToken: row.shareToken } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export const daysBetween = (from: Date, to: Date) => Math.round((to.getTime() - from.getTime()) / 86400000);

export function nextOccurrence(month: number, day: number, year: number | null, now = new Date()) {
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  if (year) {
    const date = new Date(Date.UTC(year, month - 1, day));
    return date < today ? null : date;
  }
  let date = new Date(Date.UTC(today.getUTCFullYear(), month - 1, day));
  if (date < today) date = new Date(Date.UTC(today.getUTCFullYear() + 1, month - 1, day));
  return date;
}

export const contestState = (contest: { startsAt: Date; closesAt: Date; status: string }, now = new Date()) => {
  if (contest.status !== "ACTIVE") return "CLOSED";
  if (now < contest.startsAt) return "UPCOMING";
  return now <= contest.closesAt ? "OPEN" : "CLOSED";
};

export const categoriesOf = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && !!item.trim()) : [];

export const isoDay = (date: Date) => date.toISOString().slice(0, 10);
