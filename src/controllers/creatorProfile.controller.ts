import { randomBytes } from "node:crypto";
import {
  contentTypeOf, CONTENT_TYPES, CREATOR_ACHIEVEMENTS_MAX, CREATOR_FEATURED_MAX, CREATOR_GALLERY_MAX, CREATOR_IMAGE_TYPES, CREATOR_PHOTO_MAX_BYTES, GALLERY_MAX_BYTES, thumbnailFor, urlField,
} from "../services/creator.service";
import { creatorStoreId, inspectCreatorBlob, removeCreatorBlob, signCreatorUpload } from "../services/creatorBlob";
import { prisma } from "../services/platform.service";
import { handled } from "../utils/handled";
import { ownCreator, shape } from "./creator.controller";
import { fail, found, text } from "./superadmin/shared";

const clean = (value: unknown, max: number) => text(value, max).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");

const safeName = (value: string) => value.trim().replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/-+/g, "-").slice(0, 80) || "upload";

function featuredInput(body: any, partial: boolean) {
  const data: { title?: string; contentType?: string; url?: string; description?: string | null; thumbnailUrl?: string | null } = {};
  if (!partial || body.title !== undefined) {
    const title = clean(body.title, 120);
    if (!title) fail(422, "TITLE_REQUIRED", "Enter a content title.");
    data.title = title;
  }
  if (!partial || body.type !== undefined) {
    const type = contentTypeOf(body.type);
    if (!type) fail(422, "INVALID_TYPE", `Content type must be one of ${CONTENT_TYPES.join(", ")}.`);
    data.contentType = type;
  }
  if (!partial || body.url !== undefined) {
    let url: string | null | undefined;
    try {
      url = urlField(body.url, "Content URL");
    } catch (error: any) {
      fail(422, "INVALID_URL", error.message);
    }
    if (!url) fail(422, "URL_REQUIRED", "Enter the content URL.");
    data.url = url;
    data.thumbnailUrl = thumbnailFor(url);
  }
  if (body.description !== undefined) data.description = clean(body.description, 300) || null;
  return data;
}

export const addFeatured = handled(async (req, res) => {
  const profile = await ownCreator(req);
  const count = await prisma.creatorFeaturedContent.count({ where: { profileId: profile.id } });
  if (count >= CREATOR_FEATURED_MAX) fail(409, "LIMIT_REACHED", `You can add up to ${CREATOR_FEATURED_MAX} featured items.`);
  const data = featuredInput(req.body || {}, false);
  await prisma.creatorFeaturedContent.create({ data: { ...(data as any), profileId: profile.id, sortOrder: count } });
  res.status(201).json(shape(await ownCreator(req)));
});

export const updateFeatured = handled(async (req, res) => {
  const profile = await ownCreator(req);
  const row = found(await prisma.creatorFeaturedContent.findFirst({ where: { id: String(req.params.id), profileId: profile.id } }), "Featured content");
  const data = featuredInput(req.body || {}, true);
  if (!Object.keys(data).length) fail(422, "NOTHING_TO_SAVE", "Nothing to save.");
  await prisma.creatorFeaturedContent.update({ where: { id: row.id }, data });
  res.json(shape(await ownCreator(req)));
});

export const deleteFeatured = handled(async (req, res) => {
  const profile = await ownCreator(req);
  const row = found(await prisma.creatorFeaturedContent.findFirst({ where: { id: String(req.params.id), profileId: profile.id } }), "Featured content");
  await prisma.creatorFeaturedContent.delete({ where: { id: row.id } });
  res.json(shape(await ownCreator(req)));
});

function achievementInput(body: any, partial: boolean) {
  const data: { name?: string; year?: number; description?: string | null } = {};
  if (!partial || body.name !== undefined) {
    const name = clean(body.name, 120);
    if (!name) fail(422, "NAME_REQUIRED", "Enter the achievement name.");
    data.name = name;
  }
  if (!partial || body.year !== undefined) {
    const year = Number(body.year);
    const latest = new Date().getUTCFullYear();
    if (!Number.isInteger(year) || year < 1950 || year > latest) fail(422, "INVALID_YEAR", `Enter a year between 1950 and ${latest}.`);
    data.year = year;
  }
  if (body.description !== undefined) data.description = clean(body.description, 300) || null;
  return data;
}

export const addAchievement = handled(async (req, res) => {
  const profile = await ownCreator(req);
  const count = await prisma.creatorAchievement.count({ where: { profileId: profile.id } });
  if (count >= CREATOR_ACHIEVEMENTS_MAX) fail(409, "LIMIT_REACHED", `You can add up to ${CREATOR_ACHIEVEMENTS_MAX} achievements.`);
  const data = achievementInput(req.body || {}, false);
  await prisma.creatorAchievement.create({ data: { ...(data as any), profileId: profile.id, sortOrder: count } });
  res.status(201).json(shape(await ownCreator(req)));
});

export const updateAchievement = handled(async (req, res) => {
  const profile = await ownCreator(req);
  const row = found(await prisma.creatorAchievement.findFirst({ where: { id: String(req.params.id), profileId: profile.id } }), "Achievement");
  const data = achievementInput(req.body || {}, true);
  if (!Object.keys(data).length) fail(422, "NOTHING_TO_SAVE", "Nothing to save.");
  await prisma.creatorAchievement.update({ where: { id: row.id }, data });
  res.json(shape(await ownCreator(req)));
});

export const deleteAchievement = handled(async (req, res) => {
  const profile = await ownCreator(req);
  const row = found(await prisma.creatorAchievement.findFirst({ where: { id: String(req.params.id), profileId: profile.id } }), "Achievement");
  await prisma.creatorAchievement.delete({ where: { id: row.id } });
  res.json(shape(await ownCreator(req)));
});

const UPLOADS: Record<string, { folder: string; max: number; label: string }> = {
  GALLERY: { folder: "gallery", max: GALLERY_MAX_BYTES, label: "Photos must be 10 MB or smaller." },
  PROFILE_IMAGE: { folder: "profile", max: CREATOR_PHOTO_MAX_BYTES, label: "The profile photo must be 5 MB or smaller." },
};

function uploadKind(body: any) {
  const kind = String(body?.kind ?? "").trim().toUpperCase();
  const config = UPLOADS[kind];
  if (!config) fail(422, "INVALID_KIND", "kind must be GALLERY or PROFILE_IMAGE.");
  return { kind, config };
}

function requireStore() {
  const storeId = creatorStoreId();
  if (!storeId) fail(503, "STORAGE_UNAVAILABLE", "Photo uploads are not available right now.");
  return storeId as string;
}

export const creatorUploadUrl = handled(async (req, res) => {
  const profile = await ownCreator(req);
  const { kind, config } = uploadKind(req.body);
  const fileName = clean(req.body?.fileName, 200);
  const contentType = String(req.body?.contentType ?? "").trim();
  const size = Number(req.body?.sizeBytes);
  if (!fileName || !contentType || !Number.isFinite(size) || size <= 0) fail(422, "INVALID_FILE", "fileName, contentType and sizeBytes are required.");
  if (!CREATOR_IMAGE_TYPES.includes(contentType)) fail(415, "UNSUPPORTED_TYPE", "Upload a JPG, PNG or WebP image.");
  if (size > config.max) fail(413, "FILE_TOO_LARGE", config.label);
  if (kind === "GALLERY") {
    const count = await prisma.creatorGalleryImage.count({ where: { profileId: profile.id } });
    if (count >= CREATOR_GALLERY_MAX) fail(409, "LIMIT_REACHED", `The gallery can hold up to ${CREATOR_GALLERY_MAX} photos.`);
  }
  const storeId = requireStore();
  const pathname = `creators/${profile.userId}/${config.folder}/${Date.now()}-${randomBytes(6).toString("hex")}-${safeName(fileName)}`;
  const signed = await signCreatorUpload(storeId, pathname, contentType, config.max);
  res.json({ kind, pathname, method: "PUT", contentType, maximumSizeInBytes: config.max, ...signed });
});

export const creatorConfirmUpload = handled(async (req, res) => {
  const profile = await ownCreator(req);
  const { kind, config } = uploadKind(req.body);
  const pathname = String(req.body?.pathname ?? "").trim();
  if (!pathname.startsWith(`creators/${profile.userId}/${config.folder}/`)) fail(403, "NOT_YOURS", "This upload does not belong to your account.");
  const storeId = requireStore();
  const meta = await inspectCreatorBlob(storeId, pathname).catch(() => null);
  if (!meta) fail(404, "UPLOAD_NOT_FOUND", "The uploaded file could not be found. Upload it again.");
  const blob = meta as NonNullable<typeof meta>;
  if (blob.size > config.max || !CREATOR_IMAGE_TYPES.includes(blob.contentType)) {
    await removeCreatorBlob(storeId, pathname).catch(() => undefined);
    fail(422, "INVALID_FILE", blob.size > config.max ? config.label : "Upload a JPG, PNG or WebP image.");
  }
  if (kind === "GALLERY") {
    const count = await prisma.creatorGalleryImage.count({ where: { profileId: profile.id } });
    if (count >= CREATOR_GALLERY_MAX) {
      await removeCreatorBlob(storeId, pathname).catch(() => undefined);
      fail(409, "LIMIT_REACHED", `The gallery can hold up to ${CREATOR_GALLERY_MAX} photos.`);
    }
    await prisma.creatorGalleryImage.upsert({
      where: { pathname: blob.pathname },
      create: { profileId: profile.id, url: blob.url, pathname: blob.pathname, sortOrder: count },
      update: {},
    });
    return res.status(201).json(shape(await ownCreator(req)));
  }
  const previous = profile.profileImagePathname;
  await prisma.$transaction([
    prisma.user.update({ where: { id: profile.userId }, data: { avatarMode: "PHOTO", avatarId: null } }),
    prisma.practitionerProfile.update({ where: { id: profile.id }, data: { profileImageUrl: blob.url, profileImagePathname: blob.pathname } }),
  ]);
  if (previous && previous !== blob.pathname) await removeCreatorBlob(storeId, previous).catch((error) => console.error("Old creator photo cleanup failed:", error));
  res.json(shape(await ownCreator(req)));
});

export const deleteGalleryImage = handled(async (req, res) => {
  const profile = await ownCreator(req);
  const row = found(await prisma.creatorGalleryImage.findFirst({ where: { id: String(req.params.id), profileId: profile.id } }), "Photo");
  await prisma.creatorGalleryImage.delete({ where: { id: row.id } });
  const storeId = creatorStoreId();
  if (storeId) await removeCreatorBlob(storeId, row.pathname).catch((error) => console.error("Gallery photo cleanup failed:", error));
  res.json(shape(await ownCreator(req)));
});
