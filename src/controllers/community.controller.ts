import { randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import { Response } from "express";
import {
  audienceOf, circleOf, clean, COMMUNITY_IMAGE_TYPES, daysBetween, ENTRY_PHOTO_MAX_BYTES, newPathname, nextOccurrence, requireStore, STORY_AUDIENCES,
  STORY_BODY_MAX, STORY_BODY_MIN, STORY_PHOTO_MAX_BYTES, STORY_TITLE_MAX, STORY_TOPICS, storyView, verifiedPhoto, visibleStories, WISH_MESSAGE_MAX,
} from "../services/community.service";
import { signCreatorUpload, removeCreatorBlob, creatorStoreId } from "../services/creatorBlob";
import { prisma } from "../services/platform.service";
import { handled } from "../utils/handled";
import { fail, found, paging, pageOf } from "./superadmin/shared";
import { AuthRequest } from "../middleware/auth.middleware";
import { contestOverview } from "./communityContest.controller";

const me = (req: AuthRequest) => String(req.user?.userId);

const dropBlob = (pathname?: string | null) => {
  const storeId = creatorStoreId();
  if (pathname && storeId) removeCreatorBlob(storeId, pathname).catch(() => undefined);
};

export const communityUploadUrl = handled(async (req, res) => {
  const userId = me(req);
  const purpose = String(req.body?.purpose ?? "").trim().toUpperCase();
  if (purpose !== "STORY" && purpose !== "ENTRY") fail(422, "INVALID_PURPOSE", "purpose must be STORY or ENTRY.");
  const fileName = clean(req.body?.fileName, 200);
  const contentType = String(req.body?.contentType ?? "").trim();
  const size = Number(req.body?.sizeBytes);
  if (!fileName || !contentType || !Number.isFinite(size) || size <= 0) fail(422, "INVALID_FILE", "fileName, contentType and sizeBytes are required.");
  if (!COMMUNITY_IMAGE_TYPES.includes(contentType)) fail(415, "UNSUPPORTED_TYPE", "Upload a JPG, PNG or WebP image.");
  const max = purpose === "ENTRY" ? ENTRY_PHOTO_MAX_BYTES : STORY_PHOTO_MAX_BYTES;
  if (size > max) fail(413, "FILE_TOO_LARGE", `Photos must be ${max / 1048576} MB or smaller.`);
  const storeId = requireStore();
  const pathname = newPathname(purpose, userId, fileName);
  const signed = await signCreatorUpload(storeId, pathname, contentType, max);
  res.json({ pathname, contentType, maxBytes: max, ...signed });
});

export const storyOptions = handled(async (_req, res) => {
  res.json({
    topics: STORY_TOPICS,
    audiences: STORY_AUDIENCES,
    limits: { title: STORY_TITLE_MAX, bodyMin: STORY_BODY_MIN, bodyMax: STORY_BODY_MAX, photoBytes: STORY_PHOTO_MAX_BYTES },
  });
});

const storyWhere = async (req: AuthRequest) => {
  const userId = me(req);
  const circle = await circleOf(userId);
  const filters: Prisma.CommunityStoryWhereInput[] = [visibleStories(userId, circle)];
  const topic = clean(req.query.topic, 60);
  if (topic) filters.push({ topic: { equals: topic, mode: "insensitive" } });
  const audience = req.query.audience ? audienceOf(req.query.audience) : null;
  if (audience) filters.push({ audience });
  const search = clean(req.query.search, 100);
  if (search) {
    filters.push({ OR: [
      { title: { contains: search, mode: "insensitive" } },
      { body: { contains: search, mode: "insensitive" } },
      { topic: { contains: search, mode: "insensitive" } },
    ] });
  }
  return { AND: filters } as Prisma.CommunityStoryWhereInput;
};

export const listStories = handled(async (req, res) => {
  const where = await storyWhere(req);
  const { page, limit, skip, take } = paging(req.query, 9);
  const [rows, total] = await Promise.all([
    prisma.communityStory.findMany({ where, orderBy: { createdAt: "desc" }, skip, take }),
    prisma.communityStory.count({ where }),
  ]);
  const userId = me(req);
  res.json(pageOf(rows.map(row => storyView(row, userId, false)), total, page, limit));
});

export const myStories = handled(async (req, res) => {
  const userId = me(req);
  const { page, limit, skip, take } = paging(req.query, 12);
  const where = { authorId: userId };
  const [rows, total] = await Promise.all([
    prisma.communityStory.findMany({ where, orderBy: { createdAt: "desc" }, skip, take }),
    prisma.communityStory.count({ where }),
  ]);
  res.json(pageOf(rows.map(row => storyView(row, userId, false)), total, page, limit));
});

async function readableStory(req: AuthRequest, id: string) {
  const userId = me(req);
  const circle = await circleOf(userId);
  return found(await prisma.communityStory.findFirst({ where: { AND: [{ id }, visibleStories(userId, circle)] } }), "Story");
}

export const getStory = handled(async (req, res) => {
  const row = await readableStory(req, String(req.params.id));
  res.json({ story: storyView(row, me(req), true) });
});

export const sharedStory = handled(async (req, res) => {
  const row = found(await prisma.communityStory.findFirst({ where: { shareToken: String(req.params.token), audience: "EVERYONE" } }), "Story");
  res.json({ story: storyView(row, "", true) });
});

async function storyInput(req: AuthRequest, partial: boolean, current?: { audience: string; circleId: string | null; photoPathname: string | null }) {
  const userId = me(req);
  const body = req.body || {};
  const data: Prisma.CommunityStoryUncheckedUpdateInput = {};
  if (!partial || body.authorName !== undefined) {
    const circle = partial ? null : await circleOf(userId);
    const name = clean(body.authorName, 100) || circle?.name || "";
    if (!name) fail(422, "NAME_REQUIRED", "Enter your name.");
    data.authorName = name;
  }
  if (!partial || body.title !== undefined) {
    const title = clean(body.title, STORY_TITLE_MAX);
    if (!title) fail(422, "TITLE_REQUIRED", "Give your story a title.");
    data.title = title;
  }
  if (!partial || body.story !== undefined || body.body !== undefined) {
    const story = String(body.story ?? body.body ?? "").trim().slice(0, STORY_BODY_MAX);
    if (story.length < STORY_BODY_MIN) fail(422, "STORY_TOO_SHORT", `Write at least ${STORY_BODY_MIN} characters.`);
    data.body = story;
  }
  if (!partial || body.topic !== undefined) {
    const topic = clean(body.topic, 60);
    if (!topic) fail(422, "TOPIC_REQUIRED", "Select a topic.");
    data.topic = topic;
  }
  if (body.anonymous !== undefined) data.anonymous = body.anonymous === true || body.anonymous === "true";
  if (!partial || body.audience !== undefined) {
    const audience = audienceOf(body.audience);
    if (!audience) fail(422, "INVALID_AUDIENCE", `audience must be one of ${STORY_AUDIENCES.join(", ")}.`);
    if (audience !== current?.audience || !current) {
      const circle = await circleOf(userId);
      if (audience === "MY_CREW" && !circle.companyId) fail(422, "NO_CREW", "You are not part of a crew yet.");
      if (audience === "MY_FAMILY" && !circle.familyId) fail(422, "NO_FAMILY", "You are not part of a family yet.");
      data.audience = audience as string;
      data.circleId = audience === "MY_CREW" ? circle.companyId : audience === "MY_FAMILY" ? circle.familyId : null;
    }
  }
  if (body.photoPathname !== undefined) {
    if (body.photoPathname === null || body.photoPathname === "") {
      data.photoUrl = null;
      data.photoPathname = null;
    } else if (body.photoPathname !== current?.photoPathname) {
      const photo = await verifiedPhoto(userId, "STORY", body.photoPathname, STORY_PHOTO_MAX_BYTES);
      data.photoUrl = photo.url;
      data.photoPathname = photo.pathname;
    }
  }
  return data;
}

export const createStory = handled(async (req, res) => {
  const userId = me(req);
  const data = await storyInput(req, false);
  const row = await prisma.communityStory.create({
    data: { ...(data as Prisma.CommunityStoryUncheckedCreateInput), authorId: userId, shareToken: randomBytes(16).toString("hex") },
  });
  res.status(201).json({ story: storyView(row, userId, true) });
});

async function ownStory(req: AuthRequest) {
  const row = found(await prisma.communityStory.findUnique({ where: { id: String(req.params.id) } }), "Story");
  if (row.authorId !== me(req)) fail(403, "NOT_YOURS", "You can only change your own stories.");
  return row;
}

export const updateStory = handled(async (req, res) => {
  const row = await ownStory(req);
  const data = await storyInput(req, true, row);
  if (!Object.keys(data).length) fail(422, "NOTHING_TO_SAVE", "Nothing to save.");
  const updated = await prisma.communityStory.update({ where: { id: row.id }, data });
  if (row.photoPathname && row.photoPathname !== updated.photoPathname) dropBlob(row.photoPathname);
  res.json({ story: storyView(updated, me(req), true) });
});

export const deleteStory = handled(async (req, res) => {
  const row = await ownStory(req);
  await prisma.communityStory.delete({ where: { id: row.id } });
  dropBlob(row.photoPathname);
  res.json({ message: "Story deleted." });
});

export const likeStory = handled(async (req, res) => {
  const userId = me(req);
  const row = await readableStory(req, String(req.params.id));
  const rows = await prisma.$queryRaw<Array<{ likedBy: string[] }>>`
    UPDATE "CommunityStory"
    SET "likedBy" = CASE
      WHEN ${userId} = ANY("likedBy") THEN array_remove("likedBy", ${userId})
      ELSE array_append("likedBy", ${userId})
    END
    WHERE "id" = ${row.id}
    RETURNING "likedBy"
  `;
  res.json({ likesCount: rows[0].likedBy.length, likedByMe: rows[0].likedBy.includes(userId) });
});

async function celebrationRows(userId: string) {
  const rows = await prisma.communityCelebration.findMany({ where: { active: true } });
  const now = new Date();
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const dated = rows
    .map(row => ({ row, date: nextOccurrence(row.month, row.day, row.year, now) }))
    .filter((item): item is { row: typeof rows[number]; date: Date } => !!item.date)
    .sort((a, b) => a.date.getTime() - b.date.getTime());
  const ids = dated.map(item => item.row.id);
  const wishes = ids.length ? await prisma.communityWish.findMany({ where: { celebrationId: { in: ids } }, select: { celebrationId: true, occasionYear: true, userId: true } }) : [];
  return dated.map(({ row, date }) => {
    const year = date.getUTCFullYear();
    const current = wishes.filter(wish => wish.celebrationId === row.id && wish.occasionYear === year);
    return {
      id: row.id,
      title: row.title,
      kind: row.kind,
      accent: row.accent,
      date: date.toISOString().slice(0, 10),
      daysAway: daysBetween(today, date),
      wishesCount: current.length,
      wishedByMe: current.some(wish => wish.userId === userId),
    };
  });
}

export const listCelebrations = handled(async (req, res) => {
  res.json({ celebrations: await celebrationRows(me(req)) });
});

export const sendWish = handled(async (req, res) => {
  const userId = me(req);
  const row = found(await prisma.communityCelebration.findFirst({ where: { id: String(req.params.id), active: true } }), "Celebration");
  const date = nextOccurrence(row.month, row.day, row.year);
  if (!date) fail(409, "CELEBRATION_OVER", "This celebration has passed.");
  const occasionYear = (date as Date).getUTCFullYear();
  const message = clean(req.body?.message, WISH_MESSAGE_MAX) || null;
  await prisma.communityWish.upsert({
    where: { celebrationId_userId_occasionYear: { celebrationId: row.id, userId, occasionYear } },
    update: { message },
    create: { celebrationId: row.id, userId, occasionYear, message },
  });
  const wishesCount = await prisma.communityWish.count({ where: { celebrationId: row.id, occasionYear } });
  res.status(201).json({ wishesCount, wishedByMe: true });
});

export const withdrawWish = handled(async (req, res) => {
  const userId = me(req);
  const row = found(await prisma.communityCelebration.findUnique({ where: { id: String(req.params.id) } }), "Celebration");
  const date = nextOccurrence(row.month, row.day, row.year);
  const occasionYear = (date ?? new Date()).getUTCFullYear();
  await prisma.communityWish.deleteMany({ where: { celebrationId: row.id, userId, occasionYear } });
  const wishesCount = await prisma.communityWish.count({ where: { celebrationId: row.id, occasionYear } });
  res.json({ wishesCount, wishedByMe: false });
});

export const communityHome = handled(async (req: AuthRequest, res: Response) => {
  const userId = me(req);
  const circle = await circleOf(userId);
  const [contest, celebrations, stories] = await Promise.all([
    contestOverview(userId),
    celebrationRows(userId),
    prisma.communityStory.findMany({ where: visibleStories(userId, circle), orderBy: { createdAt: "desc" }, take: 6 }),
  ]);
  res.json({
    contest,
    celebrations,
    stories: stories.map(row => storyView(row, userId, false)),
    membership: { crew: !!circle.companyId, family: !!circle.familyId },
  });
});
