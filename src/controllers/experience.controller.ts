import { Request, Response } from "express";
import { randomBytes, randomUUID } from "crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { del, head, issueSignedToken, presignUrl } from "@vercel/blob";

// Independent of resort ownership: every authenticated Anandam account can share.
const prisma = new PrismaClient();
const MAX_FILE = 5 * 1024 * 1024;
const TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const STATUS_PUBLISHED = "PUBLISHED";

type UploadedPhoto = { id: string; url: string; pathname: string; contentType: string; sizeBytes: number };
class ClientError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}
const fail = (status: number, code: string, message: string): never => { throw new ClientError(status, code, message); };
const userId = (req: Request) => {
  const value = (req as any).user?.userId;
  if (!value || typeof value !== "string") fail(401, "UNAUTHORIZED", "Please sign in.");
  return value as string;
};
const field = (value: unknown, max: number) => typeof value === "string" ? value.trim().slice(0, max) : "";
const decimal = (value: unknown) => {
  if (value === null || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 1000000000) fail(422, "INVALID_AMOUNT", "Enter a valid amount spent.");
  return new Prisma.Decimal(n.toFixed(2));
};
const integer = (value: unknown, min: number, max: number) => {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) fail(422, "INVALID_NUMBER", `Choose a number between ${min} and ${max}.`);
  return n;
};
const photosOf = (photos: Prisma.JsonValue): UploadedPhoto[] => {
  if (!Array.isArray(photos)) return [];
  return photos.filter(photo => !!photo && typeof photo === "object" && !Array.isArray(photo) && typeof (photo as any).url === "string" && typeof (photo as any).id === "string") as unknown as UploadedPhoto[];
};
const publicFields = {
  id: true, authorId: true, authorName: true, authorPhotoUrl: true, placeVisited: true,
  city: true, visitType: true, reasonForVisit: true, timeSpent: true, currency: true,
  amountSpent: true, rating: true, title: true, body: true, photos: true, likedBy: true,
  status: true, publishedAt: true, createdAt: true, updatedAt: true,
} as const;
function view(row: any, currentUser: string) {
  const { likedBy, ...safe } = row;
  return { ...safe, photos: photosOf(row.photos), likesCount: (likedBy || []).length, likedByMe: (likedBy || []).includes(currentUser), isMine: row.authorId === currentUser };
}
const own = async (req: Request) => {
  const row = await prisma.marketplaceExperience.findUnique({ where: { id: String(req.params.id) } });
  if (!row || row.authorId !== userId(req)) fail(404, "NOT_FOUND", "Experience not found in your account.");
  return row!;
};
// Classify common Experience database deployment failures without exposing secrets.
// Vercel Runtime Logs will still contain the original exception for diagnosis.
function classifyStorageError(error: any): {status: number; code: string; message: string} | null {
  const code = String(error?.code || error?.body?.code || "");
  const details = String(error?.message || "");
  if (code === "P2021" || /P2021|relation \"MarketplaceExperience\" does not exist|table \"MarketplaceExperience\" does not exist/i.test(details)) {
    return { status: 503, code: "EXPERIENCE_TABLE_MISSING", message: "Experience storage has not been set up on the backend database. Run the Experience table setup and redeploy." };
  }
  if (code === "P2022" || /P2022/i.test(details)) {
    return { status: 503, code: "EXPERIENCE_SCHEMA_MISMATCH", message: "Experience database columns do not match the deployed Prisma schema. Check the Experience database setup." };
  }
  if (code === "P6005" || /P6005|UnknownJsonError/i.test(details)) {
    return { status: 503, code: "EXPERIENCE_DATABASE_PROXY_ERROR", message: "The backend database service could not complete this query. Check Vercel backend logs and database connection settings." };
  }
  return null;
}
const wrap = (fn: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response) => {
  try {
    if (!(prisma as any).marketplaceExperience) {
      fail(503, "EXPERIENCE_CLIENT_OUTDATED", "The deployed backend Prisma Client does not include the Experience model. Regenerate Prisma Client and redeploy.");
    }
    await fn(req, res);
  } catch (e: any) {
    if (e instanceof ClientError) { res.status(e.status).json({ code: e.code, message: e.message }); return; }
    console.error("Experience API error:", {
      method: req.method, path: req.originalUrl, code: e?.code,
      message: String(e?.message || e).slice(0, 3000), meta: e?.meta,
    });
    const known = classifyStorageError(e);
    if (known) { res.status(known.status).json({ code: known.code, message: known.message }); return; }
    res.status(500).json({ code: "EXPERIENCE_ERROR", message: "Unable to complete your experience request. Check the backend Experience API runtime logs." });
  }
};
const input = (data: Record<string, any>, required: boolean) => {
  const result: any = {};
  const fields: [string, number][] = [
    ["authorName", 100], ["placeVisited", 180], ["city", 120], ["visitType", 40],
    ["reasonForVisit", 500], ["timeSpent", 80], ["currency", 3],
    ["title", 200], ["body", 30000],
  ];
  for (const [name, limit] of fields) if (Object.prototype.hasOwnProperty.call(data, name)) result[name] = field(data[name], limit);
  if (Object.prototype.hasOwnProperty.call(data, "amountSpent")) result.amountSpent = decimal(data.amountSpent);
  if (Object.prototype.hasOwnProperty.call(data, "rating")) result.rating = data.rating === "" || data.rating == null ? null : integer(data.rating, 1, 5);
  if (result.visitType && !["DAY_VISIT", "OVERNIGHT_STAY"].includes(result.visitType)) fail(422, "VISIT_TYPE", "Choose day visit or overnight stay.");
  if (result.currency && !/^[A-Z]{3}$/.test(result.currency)) fail(422, "CURRENCY", "Choose a three-letter currency code.");
  if (required) {
    for (const name of ["authorName", "placeVisited", "city", "visitType", "reasonForVisit", "timeSpent", "title", "body"])
      if (!result[name]) fail(422, "REQUIRED_FIELD", `${name} is required.`);
    if (result.amountSpent === null || result.amountSpent === undefined) fail(422, "REQUIRED_AMOUNT", "Amount spent is required (enter 0 if free).");
  }
  return result;
};

// GET published community experiences. Never return drafts or private identity arrays.
export const listExperiences = wrap(async (req, res) => {
  const page = Math.max(1, Math.min(100000, Math.floor(Number(req.query.page) || 1)));
  const limit = Math.max(1, Math.min(24, Math.floor(Number(req.query.limit) || 12)));
  const search = field(req.query.search, 120);
  const city = field(req.query.city, 120);
  const place = field(req.query.place, 180);
  const currency = field(req.query.currency, 3).toUpperCase();
  const visitType = field(req.query.visitType, 40).toUpperCase();
  const minAmount = req.query.minAmount === undefined || req.query.minAmount === "" ? null : Number(req.query.minAmount);
  const maxAmount = req.query.maxAmount === undefined || req.query.maxAmount === "" ? null : Number(req.query.maxAmount);
  if ((minAmount !== null && !Number.isFinite(minAmount)) || (maxAmount !== null && !Number.isFinite(maxAmount))) fail(422, "INVALID_AMOUNT", "Enter a valid cost range.");
  const amount: Prisma.DecimalNullableFilter = {};
  if (minAmount !== null) amount.gte = new Prisma.Decimal(minAmount);
  if (maxAmount !== null) amount.lte = new Prisma.Decimal(maxAmount);
  const where: Prisma.MarketplaceExperienceWhereInput = {
    status: STATUS_PUBLISHED,
    ...(city ? { city: { equals: city, mode: "insensitive" } } : {}),
    ...(place ? { placeVisited: { contains: place, mode: "insensitive" } } : {}),
    ...(currency ? { currency } : {}),
    ...(["DAY_VISIT", "OVERNIGHT_STAY"].includes(visitType) ? { visitType } : {}),
    ...(Object.keys(amount).length ? { amountSpent: amount } : {}),
    ...(search ? { OR: [
      { title: { contains: search, mode: "insensitive" } },
      { placeVisited: { contains: search, mode: "insensitive" } },
      { city: { contains: search, mode: "insensitive" } },
      { reasonForVisit: { contains: search, mode: "insensitive" } },
    ] } : {}),
  };
  const sort = String(req.query.sort || "recent");
  const orderBy: Prisma.MarketplaceExperienceOrderByWithRelationInput[] =
    sort === "cost_low" ? [{ amountSpent: { sort: "asc", nulls: "last" } }, { publishedAt: "desc" }]
    : sort === "cost_high" ? [{ amountSpent: { sort: "desc", nulls: "last" } }, { publishedAt: "desc" }]
    : sort === "rating" ? [{ rating: { sort: "desc", nulls: "last" } }, { publishedAt: "desc" }]
    : [{ publishedAt: "desc" }];
  const [rows, total] = await Promise.all([
    prisma.marketplaceExperience.findMany({ where, select: publicFields, orderBy, skip: (page - 1) * limit, take: limit }),
    prisma.marketplaceExperience.count({ where }),
  ]);
  res.json({ experiences: rows.map(row => view(row, userId(req))), pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } });
});

export const experiencePlaces = wrap(async (req, res) => {
  const search = field(req.query.search, 120);
  const where: Prisma.MarketplaceExperienceWhereInput = {
    status: STATUS_PUBLISHED,
    ...(search ? { OR: [
      { placeVisited: { contains: search, mode: "insensitive" } },
      { city: { contains: search, mode: "insensitive" } },
    ] } : {}),
  };
  const groups = await prisma.marketplaceExperience.groupBy({
    by: ["city", "currency"], where, _count: { _all: true }, _avg: { amountSpent: true, rating: true },
    _min: { amountSpent: true }, _max: { amountSpent: true },
    orderBy: { _count: { id: "desc" } }, take: 100,
  });
  res.json({ places: groups.map(group => ({
    city: group.city, currency: group.currency, experiences: group._count._all,
    averageCost: group._avg.amountSpent ? Number(group._avg.amountSpent) : null,
    lowestCost: group._min.amountSpent ? Number(group._min.amountSpent) : null,
    highestCost: group._max.amountSpent ? Number(group._max.amountSpent) : null,
    averageRating: group._avg.rating ? Number(group._avg.rating.toFixed(1)) : null,
  })) });
});
export const mine = wrap(async (req, res) => {
  const rows = await prisma.marketplaceExperience.findMany({ where: { authorId: userId(req) }, select: publicFields, orderBy: { updatedAt: "desc" }, take: 100 });
  res.json({ experiences: rows.map(row => view(row, userId(req))) });
});
export const getExperience = wrap(async (req, res) => {
  const row = await prisma.marketplaceExperience.findUnique({ where: { id: String(req.params.id) }, select: publicFields });
  if (!row || (row.status !== STATUS_PUBLISHED && row.authorId !== userId(req))) fail(404, "NOT_FOUND", "Experience not found.");
  res.json({ experience: view(row, userId(req)) });
});
export const createExperience = wrap(async (req, res) => {
  const authorId = userId(req);
  const user = await prisma.user.findUnique({ where: { id: authorId }, select: { fullName: true } });
  if (!user) fail(401, "UNAUTHORIZED", "Account not found.");
  const values = input(req.body || {}, false);
  const experience = await prisma.marketplaceExperience.create({ data: {
    authorId, authorName: values.authorName || user!.fullName,
    placeVisited: values.placeVisited || "", city: values.city || "",
    visitType: values.visitType || "DAY_VISIT", reasonForVisit: values.reasonForVisit || "",
    timeSpent: values.timeSpent || "", currency: values.currency || "INR",
    amountSpent: values.amountSpent ?? null, rating: values.rating ?? null,
    title: values.title || "", body: values.body || "", photos: [],
  }, select: publicFields });
  res.status(201).json({ experience: view(experience, authorId) });
});
export const updateExperience = wrap(async (req, res) => {
  const previous = await own(req);
  const data = input(req.body || {}, false);
  if (!Object.keys(data).length) fail(422, "EMPTY_UPDATE", "No updated fields supplied.");
  const row = await prisma.marketplaceExperience.update({ where: { id: previous.id }, data: { ...data, status: "DRAFT", publishedAt: null }, select: publicFields });
  res.json({ experience: view(row, userId(req)) });
});
export const publishExperience = wrap(async (req, res) => {
  const previous = await own(req);
  input({ ...previous, amountSpent: previous.amountSpent?.toString() ?? null }, true);
  const images = photosOf(previous.photos);
  // A gallery of 0-4 photos is valid; the requested feature is optional.
  if (images.length > 4) fail(422, "PHOTO_LIMIT", "Maximum four experience photos.");
  const row = await prisma.marketplaceExperience.update({ where: { id: previous.id }, data: { status: STATUS_PUBLISHED, publishedAt: new Date() }, select: publicFields });
  res.json({ experience: view(row, userId(req)) });
});
export const deleteExperience = wrap(async (req, res) => {
  const previous = await own(req);
  await prisma.marketplaceExperience.delete({ where: { id: previous.id } });
  const credentials = blobCredentials(false);
  if (credentials) await Promise.allSettled([
    ...photosOf(previous.photos).map(photo => del(photo.pathname, credentials)),
    ...(previous.authorPhotoPathname ? [del(previous.authorPhotoPathname, credentials)] : []),
  ]);
  res.json({ message: "Experience deleted." });
});

// One atomic SQL update prevents lost concurrent likes without starting a long
// interactive transaction (important for existing Prisma Postgres connectivity).
export const likeExperience = wrap(async (req, res) => {
  const id = String(req.params.id), uid = userId(req);
  const rows = await prisma.$queryRaw<Array<{ likedBy: string[] }>>`
    UPDATE "MarketplaceExperience"
    SET "likedBy" = CASE
      WHEN ${uid} = ANY("likedBy") THEN array_remove("likedBy", ${uid})
      ELSE array_append("likedBy", ${uid})
    END,
    "updatedAt" = CURRENT_TIMESTAMP
    WHERE "id" = ${id} AND "status" = 'PUBLISHED' AND "authorId" <> ${uid}
    RETURNING "likedBy"
  `;
  if (!rows.length) fail(404, "NOT_FOUND", "Experience not found.");
  res.json({ likesCount: rows[0].likedBy.length, likedByMe: rows[0].likedBy.includes(uid) });
});

function blobCredentials(required = true): { token: string; storeId: string } | null {
  const token = (process.env.EXPERIENCE_BLOB_READ_WRITE_TOKEN || process.env.RESORT_IMAGE_BLOB_READ_WRITE_TOKEN || process.env.BLOB_READ_WRITE_TOKEN || "").trim();
  const storeId = (process.env.EXPERIENCE_BLOB_STORE_ID || process.env.RESORT_IMAGE_BLOB_STORE_ID || "").trim();
  if (required && (!token || !storeId)) fail(500, "BLOB_CONFIG_MISSING", "Image storage needs a read/write token and store ID.");
  return token && storeId ? { token, storeId } : null;
}
const safeName = (value: unknown) => field(value, 120).replace(/[^a-zA-Z0-9._-]/g, "-") || "photo.jpg";
const filePrefix = (row: { id: string; authorId: string }, kind: string) => `experiences/${row.authorId}/${row.id}/${kind.toLowerCase()}/`;
export const presignExperienceImage = wrap(async (req, res) => {
  const story = await own(req);
  const kind = String(req.body?.kind || "GALLERY").toUpperCase();
  if (!["GALLERY", "AUTHOR"].includes(kind)) fail(422, "IMAGE_KIND", "Image kind must be GALLERY or AUTHOR.");
  const contentType = field(req.body?.contentType, 40).toLowerCase();
  const sizeBytes = integer(req.body?.sizeBytes, 1, MAX_FILE);
  if (!TYPES.has(contentType)) fail(415, "IMAGE_TYPE", "Use JPG, PNG or WebP.");
  if (kind === "GALLERY" && photosOf(story.photos).length >= 4) fail(422, "PHOTO_LIMIT", "Maximum four experience photos.");
  const cred = blobCredentials()!;
  const pathname = `${filePrefix(story, kind)}${randomBytes(12).toString("hex")}-${safeName(req.body?.fileName)}`;
  const validUntil = Date.now() + 15 * 60 * 1000;
  const signed = await issueSignedToken({ ...cred, pathname, operations: ["put"], validUntil, allowedContentTypes: [contentType], maximumSizeInBytes: MAX_FILE });
  const { presignedUrl } = await presignUrl(signed, { access: "public", operation: "put", pathname, validUntil, allowedContentTypes: [contentType], maximumSizeInBytes: MAX_FILE, allowOverwrite: false });
  res.json({ uploadUrl: presignedUrl, pathname, contentType, sizeBytes, expiresAt: new Date(validUntil).toISOString() });
});
export const confirmExperienceImage = wrap(async (req, res) => {
  const story = await own(req);
  const kind = String(req.body?.kind || "GALLERY").toUpperCase();
  if (!["GALLERY", "AUTHOR"].includes(kind)) fail(422, "IMAGE_KIND", "Invalid image kind.");
  const pathname = field(req.body?.pathname, 400);
  const base = filePrefix(story, kind);
  if (!pathname.startsWith(base) || !/^[0-9a-f]{24}-[a-zA-Z0-9._-]{1,120}$/.test(pathname.slice(base.length))) fail(403, "IMAGE_PATH", "Image does not belong to your experience.");
  const cred = blobCredentials()!;
  const meta = await head(pathname, cred);
  if (!TYPES.has(meta.contentType) || meta.size < 1 || meta.size > MAX_FILE) fail(422, "IMAGE_INVALID", "Uploaded image is invalid.");
  const photo: UploadedPhoto = { id: randomUUID(), url: meta.url, pathname: meta.pathname, contentType: meta.contentType, sizeBytes: meta.size };
  if (kind === "AUTHOR") {
    const previousPath = story.authorPhotoPathname;
    const row = await prisma.marketplaceExperience.update({ where: { id: story.id }, data: { authorPhotoUrl: photo.url, authorPhotoPathname: photo.pathname, status: "DRAFT", publishedAt: null }, select: publicFields });
    if (previousPath && previousPath !== photo.pathname) await del(previousPath, cred).catch(console.error);
    res.status(201).json({ image: photo, experience: view(row, userId(req)) });
    return;
  }
  const existing = photosOf(story.photos);
  const already = existing.find(v => v.pathname === pathname);
  if (already) { res.json({ image: already, alreadyConfirmed: true }); return; }
  if (existing.length >= 4) fail(422, "PHOTO_LIMIT", "Maximum four experience photos.");
  const row = await prisma.marketplaceExperience.update({ where: { id: story.id }, data: { photos: [...existing, photo] as any, status: "DRAFT", publishedAt: null }, select: publicFields });
  res.status(201).json({ image: photo, experience: view(row, userId(req)) });
});
export const deleteExperienceImage = wrap(async (req, res) => {
  const row = await own(req);
  const picture = photosOf(row.photos).find(p => p.id === String(req.params.imageId));
  if (!picture) fail(404, "PHOTO_NOT_FOUND", "Photo not found.");
  await prisma.marketplaceExperience.update({ where: { id: row.id }, data: {
    photos: photosOf(row.photos).filter(p => p.id !== picture!.id) as any, status: "DRAFT", publishedAt: null,
  } });
  const cred = blobCredentials(false);
  if (cred) await del(picture!.pathname, cred).catch(console.error);
  res.json({ message: "Photo removed." });
});
