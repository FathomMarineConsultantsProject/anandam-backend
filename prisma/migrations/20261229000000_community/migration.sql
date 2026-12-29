CREATE TABLE "CommunityStory" (
  "id" TEXT NOT NULL,
  "authorId" TEXT NOT NULL,
  "authorName" TEXT NOT NULL,
  "anonymous" BOOLEAN NOT NULL DEFAULT false,
  "audience" TEXT NOT NULL DEFAULT 'EVERYONE',
  "circleId" TEXT,
  "topic" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "photoUrl" TEXT,
  "photoPathname" TEXT,
  "likedBy" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "shareToken" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "CommunityStory_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CommunityContest" (
  "id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "subtitle" TEXT,
  "prize" TEXT,
  "rules" TEXT,
  "categories" JSONB NOT NULL DEFAULT '[]',
  "votesPerUser" INTEGER NOT NULL DEFAULT 3,
  "entriesPerUser" INTEGER NOT NULL DEFAULT 3,
  "startsAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "closesAt" TIMESTAMP(3) NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "CommunityContest_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CommunityContestEntry" (
  "id" TEXT NOT NULL,
  "contestId" TEXT NOT NULL,
  "authorId" TEXT NOT NULL,
  "authorName" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "photoUrl" TEXT NOT NULL,
  "photoPathname" TEXT NOT NULL,
  "allowInstagram" BOOLEAN NOT NULL DEFAULT false,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "votesCount" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CommunityContestEntry_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CommunityContestVote" (
  "id" TEXT NOT NULL,
  "contestId" TEXT NOT NULL,
  "entryId" TEXT NOT NULL,
  "voterId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CommunityContestVote_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CommunityCelebration" (
  "id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "kind" TEXT NOT NULL DEFAULT 'HOLIDAY',
  "month" INTEGER NOT NULL,
  "day" INTEGER NOT NULL,
  "year" INTEGER,
  "accent" TEXT,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "CommunityCelebration_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CommunityWish" (
  "id" TEXT NOT NULL,
  "celebrationId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "occasionYear" INTEGER NOT NULL,
  "message" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CommunityWish_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CommunityStory_shareToken_key" ON "CommunityStory"("shareToken");
CREATE INDEX "CommunityStory_audience_circleId_createdAt_idx" ON "CommunityStory"("audience", "circleId", "createdAt");
CREATE INDEX "CommunityStory_authorId_createdAt_idx" ON "CommunityStory"("authorId", "createdAt");
CREATE INDEX "CommunityStory_topic_createdAt_idx" ON "CommunityStory"("topic", "createdAt");
CREATE INDEX "CommunityContest_status_closesAt_idx" ON "CommunityContest"("status", "closesAt");
CREATE UNIQUE INDEX "CommunityContestEntry_photoPathname_key" ON "CommunityContestEntry"("photoPathname");
CREATE INDEX "CommunityContestEntry_contestId_status_votesCount_idx" ON "CommunityContestEntry"("contestId", "status", "votesCount");
CREATE INDEX "CommunityContestEntry_contestId_category_createdAt_idx" ON "CommunityContestEntry"("contestId", "category", "createdAt");
CREATE INDEX "CommunityContestEntry_authorId_createdAt_idx" ON "CommunityContestEntry"("authorId", "createdAt");
CREATE UNIQUE INDEX "CommunityContestVote_entryId_voterId_key" ON "CommunityContestVote"("entryId", "voterId");
CREATE INDEX "CommunityContestVote_contestId_voterId_idx" ON "CommunityContestVote"("contestId", "voterId");
CREATE INDEX "CommunityCelebration_active_month_day_idx" ON "CommunityCelebration"("active", "month", "day");
CREATE UNIQUE INDEX "CommunityWish_celebrationId_userId_occasionYear_key" ON "CommunityWish"("celebrationId", "userId", "occasionYear");
CREATE INDEX "CommunityWish_celebrationId_occasionYear_idx" ON "CommunityWish"("celebrationId", "occasionYear");

ALTER TABLE "CommunityContestEntry" ADD CONSTRAINT "CommunityContestEntry_contestId_fkey" FOREIGN KEY ("contestId") REFERENCES "CommunityContest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CommunityContestVote" ADD CONSTRAINT "CommunityContestVote_contestId_fkey" FOREIGN KEY ("contestId") REFERENCES "CommunityContest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CommunityContestVote" ADD CONSTRAINT "CommunityContestVote_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "CommunityContestEntry"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CommunityWish" ADD CONSTRAINT "CommunityWish_celebrationId_fkey" FOREIGN KEY ("celebrationId") REFERENCES "CommunityCelebration"("id") ON DELETE CASCADE ON UPDATE CASCADE;

INSERT INTO "CommunityCelebration" ("id", "title", "kind", "month", "day", "accent", "updatedAt") VALUES
  ('celebration-christmas', 'Christmas on board', 'HOLIDAY', 12, 25, 'GOLD', CURRENT_TIMESTAMP),
  ('celebration-seafarer-day', 'Day of the Seafarer', 'HOLIDAY', 6, 25, 'BLUE', CURRENT_TIMESTAMP);
