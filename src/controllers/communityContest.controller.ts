import { Prisma } from "@prisma/client";
import {
  categoriesOf, clean, contestState, DEFAULT_CONTEST_CATEGORIES, ENTRY_PHOTO_MAX_BYTES, verifiedPhoto,
} from "../services/community.service";
import { creatorStoreId, removeCreatorBlob } from "../services/creatorBlob";
import { prisma } from "../services/platform.service";
import { AuthRequest } from "../middleware/auth.middleware";
import { handled } from "../utils/handled";
import { fail, found, paging, pageOf } from "./superadmin/shared";

const me = (req: AuthRequest) => String(req.user?.userId);

async function activeContest(id?: string) {
  if (id) return prisma.communityContest.findUnique({ where: { id } });
  const open = await prisma.communityContest.findFirst({ where: { status: "ACTIVE" }, orderBy: { closesAt: "desc" } });
  return open ?? prisma.communityContest.findFirst({ orderBy: { closesAt: "desc" } });
}

const entryView = (row: any, userId: string, votedIds: Set<string>) => ({
  id: row.id,
  title: row.title,
  category: row.category,
  photoUrl: row.photoUrl,
  author: { name: row.authorName },
  votesCount: row.votesCount,
  votedByMe: votedIds.has(row.id),
  isMine: row.authorId === userId,
  createdAt: row.createdAt,
});

const contestView = (contest: any, myVotes: number) => {
  const now = new Date();
  const state = contestState(contest, now);
  const seconds = Math.max(0, Math.floor((contest.closesAt.getTime() - now.getTime()) / 1000));
  return {
    id: contest.id,
    title: contest.title,
    subtitle: contest.subtitle,
    prize: contest.prize,
    rules: contest.rules,
    categories: categoriesOf(contest.categories),
    status: contest.status,
    state,
    startsAt: contest.startsAt,
    closesAt: contest.closesAt,
    countdown: state === "OPEN" ? { days: Math.floor(seconds / 86400), hours: Math.floor((seconds % 86400) / 3600), minutes: Math.floor((seconds % 3600) / 60), seconds: seconds % 60 } : null,
    secondsLeft: state === "OPEN" ? seconds : 0,
    votesPerUser: contest.votesPerUser,
    entriesPerUser: contest.entriesPerUser,
    myVotes: { used: myVotes, remaining: Math.max(0, contest.votesPerUser - myVotes) },
  };
};

async function leaderboardOf(contestId: string, limit: number) {
  const rows = await prisma.communityContestEntry.findMany({
    where: { contestId, status: "ACTIVE" },
    orderBy: [{ votesCount: "desc" }, { createdAt: "asc" }],
    take: limit,
  });
  return rows.map((row, index) => ({ rank: index + 1, entryId: row.id, title: row.title, author: { name: row.authorName }, photoUrl: row.photoUrl, votesCount: row.votesCount }));
}

export async function contestOverview(userId: string) {
  const contest = await activeContest();
  if (!contest) return null;
  const myVotes = await prisma.communityContestVote.count({ where: { contestId: contest.id, voterId: userId } });
  return { ...contestView(contest, myVotes), leaderboard: await leaderboardOf(contest.id, 3) };
}

export const getContest = handled(async (req, res) => {
  const overview = await contestOverview(me(req));
  if (!overview) fail(404, "NO_CONTEST", "There is no photo contest right now.");
  res.json({ contest: overview });
});

export const getLeaderboard = handled(async (req, res) => {
  const contest = found(await activeContest(), "Contest");
  const limit = Math.min(50, Math.max(1, Math.floor(Number(req.query.limit) || 3)));
  res.json({ leaderboard: await leaderboardOf(contest.id, limit) });
});

export const listEntries = handled(async (req, res) => {
  const userId = me(req);
  const contest = found(await activeContest(), "Contest");
  const where: Prisma.CommunityContestEntryWhereInput = { contestId: contest.id, status: "ACTIVE" };
  const category = clean(req.query.category, 60);
  if (category && category.toLowerCase() !== "all") where.category = { equals: category, mode: "insensitive" };
  const sort = String(req.query.sort ?? "votes");
  const orderBy: Prisma.CommunityContestEntryOrderByWithRelationInput[] = sort === "recent" ? [{ createdAt: "desc" }] : [{ votesCount: "desc" }, { createdAt: "asc" }];
  const { page, limit, skip, take } = paging(req.query, 12);
  const [rows, total, votes] = await Promise.all([
    prisma.communityContestEntry.findMany({ where, orderBy, skip, take }),
    prisma.communityContestEntry.count({ where }),
    prisma.communityContestVote.findMany({ where: { contestId: contest.id, voterId: userId }, select: { entryId: true } }),
  ]);
  const voted = new Set(votes.map(vote => vote.entryId));
  res.json(pageOf(rows.map(row => entryView(row, userId, voted)), total, page, limit));
});

export const myEntries = handled(async (req, res) => {
  const userId = me(req);
  const contest = found(await activeContest(), "Contest");
  const rows = await prisma.communityContestEntry.findMany({ where: { contestId: contest.id, authorId: userId, status: "ACTIVE" }, orderBy: { createdAt: "desc" } });
  res.json({ entries: rows.map(row => entryView(row, userId, new Set())) });
});

export const myVotes = handled(async (req, res) => {
  const contest = found(await activeContest(), "Contest");
  const votes = await prisma.communityContestVote.findMany({ where: { contestId: contest.id, voterId: me(req) }, select: { entryId: true } });
  res.json({ limit: contest.votesPerUser, used: votes.length, remaining: Math.max(0, contest.votesPerUser - votes.length), entryIds: votes.map(vote => vote.entryId) });
});

export const createEntry = handled(async (req, res) => {
  const userId = me(req);
  const body = req.body || {};
  const contest = found(await activeContest(), "Contest");
  if (contestState(contest) !== "OPEN") fail(409, "CONTEST_CLOSED", "This contest is not accepting entries.");
  const authorName = clean(body.authorName, 100) || clean((await prisma.user.findUnique({ where: { id: userId }, select: { fullName: true } }))?.fullName, 100);
  if (!authorName) fail(422, "NAME_REQUIRED", "Enter your name.");
  const title = clean(body.title, 120);
  if (!title) fail(422, "TITLE_REQUIRED", "Give your photo a title.");
  const categories = categoriesOf(contest.categories);
  const category = categories.find(item => item.toLowerCase() === clean(body.category, 60).toLowerCase());
  if (!category) fail(422, "INVALID_CATEGORY", `Category must be one of ${categories.join(", ")}.`);
  const mine = await prisma.communityContestEntry.count({ where: { contestId: contest.id, authorId: userId, status: "ACTIVE" } });
  if (mine >= contest.entriesPerUser) fail(409, "LIMIT_REACHED", `You can enter up to ${contest.entriesPerUser} photos.`);
  const photo = await verifiedPhoto(userId, "ENTRY", body.photoPathname, ENTRY_PHOTO_MAX_BYTES);
  const taken = await prisma.communityContestEntry.findUnique({ where: { photoPathname: photo.pathname } });
  if (taken) fail(409, "ALREADY_ENTERED", "That photo is already entered.");
  const row = await prisma.communityContestEntry.create({
    data: {
      contestId: contest.id, authorId: userId, authorName, title, category,
      photoUrl: photo.url, photoPathname: photo.pathname, allowInstagram: body.allowInstagram === true || body.allowInstagram === "true",
    },
  });
  res.status(201).json({ entry: entryView(row, userId, new Set()) });
});

export const deleteEntry = handled(async (req, res) => {
  const row = found(await prisma.communityContestEntry.findUnique({ where: { id: String(req.params.id) } }), "Entry");
  if (row.authorId !== me(req)) fail(403, "NOT_YOURS", "You can only remove your own entries.");
  await prisma.communityContestEntry.delete({ where: { id: row.id } });
  const storeId = creatorStoreId();
  if (storeId) removeCreatorBlob(storeId, row.photoPathname).catch(() => undefined);
  res.json({ message: "Entry removed." });
});

async function recount(entryId: string) {
  const votesCount = await prisma.communityContestVote.count({ where: { entryId } });
  await prisma.communityContestEntry.update({ where: { id: entryId }, data: { votesCount } });
  return votesCount;
}

export const voteEntry = handled(async (req, res) => {
  const userId = me(req);
  const entry = found(await prisma.communityContestEntry.findFirst({ where: { id: String(req.params.id), status: "ACTIVE" } }), "Entry");
  const contest = found(await prisma.communityContest.findUnique({ where: { id: entry.contestId } }), "Contest");
  if (contestState(contest) !== "OPEN") fail(409, "CONTEST_CLOSED", "Voting is closed for this contest.");
  if (entry.authorId === userId) fail(403, "OWN_ENTRY", "You cannot vote for your own photo.");
  const existing = await prisma.communityContestVote.findUnique({ where: { entryId_voterId: { entryId: entry.id, voterId: userId } } });
  if (existing) {
    const votesCount = await recount(entry.id);
    res.json({ votesCount, votedByMe: true, remaining: Math.max(0, contest.votesPerUser - await prisma.communityContestVote.count({ where: { contestId: contest.id, voterId: userId } })) });
    return;
  }
  const inserted = await prisma.$queryRaw<Array<{ id: string }>>`
    INSERT INTO "CommunityContestVote" ("id", "contestId", "entryId", "voterId")
    SELECT gen_random_uuid()::text, ${contest.id}, ${entry.id}, ${userId}
    WHERE (SELECT count(*) FROM "CommunityContestVote" WHERE "contestId" = ${contest.id} AND "voterId" = ${userId}) < ${contest.votesPerUser}
    ON CONFLICT DO NOTHING
    RETURNING "id"
  `;
  const alreadyThere = inserted.length ? null : await prisma.communityContestVote.findUnique({ where: { entryId_voterId: { entryId: entry.id, voterId: userId } } });
  if (!inserted.length && !alreadyThere) fail(409, "VOTE_LIMIT", `You can vote for up to ${contest.votesPerUser} photos. Remove a vote to pick another.`);
  const votesCount = await recount(entry.id);
  const used = await prisma.communityContestVote.count({ where: { contestId: contest.id, voterId: userId } });
  res.status(inserted.length ? 201 : 200).json({ votesCount, votedByMe: true, remaining: Math.max(0, contest.votesPerUser - used) });
});

export const unvoteEntry = handled(async (req, res) => {
  const userId = me(req);
  const entry = found(await prisma.communityContestEntry.findUnique({ where: { id: String(req.params.id) } }), "Entry");
  const contest = found(await prisma.communityContest.findUnique({ where: { id: entry.contestId } }), "Contest");
  if (contestState(contest) !== "OPEN") fail(409, "CONTEST_CLOSED", "Voting is closed for this contest.");
  await prisma.communityContestVote.deleteMany({ where: { entryId: entry.id, voterId: userId } });
  const votesCount = await recount(entry.id);
  const used = await prisma.communityContestVote.count({ where: { contestId: contest.id, voterId: userId } });
  res.json({ votesCount, votedByMe: false, remaining: Math.max(0, contest.votesPerUser - used) });
});

function contestInput(body: any, partial: boolean) {
  const data: Prisma.CommunityContestUncheckedUpdateInput = {};
  if (!partial || body.title !== undefined) {
    const title = clean(body.title, 150);
    if (!title) fail(422, "TITLE_REQUIRED", "Enter the contest title.");
    data.title = title;
  }
  if (body.subtitle !== undefined) data.subtitle = clean(body.subtitle, 300) || null;
  if (body.prize !== undefined) data.prize = clean(body.prize, 600) || null;
  if (body.rules !== undefined) data.rules = clean(body.rules, 2000) || null;
  if (!partial || body.closesAt !== undefined) {
    const closesAt = new Date(body.closesAt);
    if (Number.isNaN(closesAt.getTime())) fail(422, "INVALID_DATE", "closesAt must be a valid date.");
    data.closesAt = closesAt;
  }
  if (body.startsAt !== undefined) {
    const startsAt = new Date(body.startsAt);
    if (Number.isNaN(startsAt.getTime())) fail(422, "INVALID_DATE", "startsAt must be a valid date.");
    data.startsAt = startsAt;
  }
  if (body.categories !== undefined || !partial) {
    const list = body.categories === undefined ? DEFAULT_CONTEST_CATEGORIES : categoriesOf(body.categories).map(item => clean(item, 60)).filter(Boolean);
    if (!list.length || list.length > 12) fail(422, "INVALID_CATEGORIES", "Provide between 1 and 12 categories.");
    data.categories = Array.from(new Set(list));
  }
  for (const [key, max] of [["votesPerUser", 20], ["entriesPerUser", 20]] as const) {
    if (body[key] !== undefined) {
      const value = Number(body[key]);
      if (!Number.isInteger(value) || value < 1 || value > max) fail(422, "INVALID_NUMBER", `${key} must be a whole number from 1 to ${max}.`);
      data[key] = value;
    }
  }
  if (body.status !== undefined) {
    const status = String(body.status).toUpperCase();
    if (!["ACTIVE", "CLOSED", "DRAFT"].includes(status)) fail(422, "INVALID_STATUS", "status must be ACTIVE, CLOSED or DRAFT.");
    data.status = status;
  }
  return data;
}

export const adminListContests = handled(async (_req, res) => {
  const rows = await prisma.communityContest.findMany({ orderBy: { closesAt: "desc" }, include: { _count: { select: { entries: true, votes: true } } } });
  res.json({ contests: rows.map(row => ({ ...contestView(row, 0), entriesCount: row._count.entries, votesCount: row._count.votes })) });
});

export const adminCreateContest = handled(async (req, res) => {
  const data = contestInput(req.body || {}, false) as Prisma.CommunityContestUncheckedCreateInput;
  const row = await prisma.communityContest.create({ data });
  res.status(201).json({ contest: contestView(row, 0) });
});

export const adminUpdateContest = handled(async (req, res) => {
  const row = found(await prisma.communityContest.findUnique({ where: { id: String(req.params.id) } }), "Contest");
  const data = contestInput(req.body || {}, true);
  if (!Object.keys(data).length) fail(422, "NOTHING_TO_SAVE", "Nothing to save.");
  const updated = await prisma.communityContest.update({ where: { id: row.id }, data });
  res.json({ contest: contestView(updated, 0) });
});

export const adminListEntries = handled(async (req, res) => {
  const contest = found(await prisma.communityContest.findUnique({ where: { id: String(req.params.id) } }), "Contest");
  const { page, limit, skip, take } = paging(req.query, 24);
  const where = { contestId: contest.id };
  const [rows, total] = await Promise.all([
    prisma.communityContestEntry.findMany({ where, orderBy: [{ votesCount: "desc" }, { createdAt: "asc" }], skip, take }),
    prisma.communityContestEntry.count({ where }),
  ]);
  res.json(pageOf(rows.map(row => ({ ...entryView(row, "", new Set()), status: row.status, authorId: row.authorId, allowInstagram: row.allowInstagram })), total, page, limit));
});

export const adminSetEntryStatus = handled(async (req, res) => {
  const row = found(await prisma.communityContestEntry.findUnique({ where: { id: String(req.params.id) } }), "Entry");
  const status = String(req.body?.status ?? "").toUpperCase();
  if (!["ACTIVE", "REMOVED"].includes(status)) fail(422, "INVALID_STATUS", "status must be ACTIVE or REMOVED.");
  const updated = await prisma.communityContestEntry.update({ where: { id: row.id }, data: { status } });
  res.json({ entry: { id: updated.id, status: updated.status } });
});
