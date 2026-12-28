-- AlterTable
ALTER TABLE "PractitionerProfile" ADD COLUMN     "creatorPhone" TEXT,
ADD COLUMN     "experienceRange" TEXT,
ADD COLUMN     "extraLinks" JSONB NOT NULL DEFAULT '[]';

-- CreateTable
CREATE TABLE "CreatorFeaturedContent" (
    "id" TEXT NOT NULL,
    "profileId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "description" TEXT,
    "thumbnailUrl" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CreatorFeaturedContent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CreatorGalleryImage" (
    "id" TEXT NOT NULL,
    "profileId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "pathname" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CreatorGalleryImage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CreatorAchievement" (
    "id" TEXT NOT NULL,
    "profileId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "description" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CreatorAchievement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CreatorFeaturedContent_profileId_sortOrder_idx" ON "CreatorFeaturedContent"("profileId", "sortOrder");

-- CreateIndex
CREATE UNIQUE INDEX "CreatorGalleryImage_pathname_key" ON "CreatorGalleryImage"("pathname");

-- CreateIndex
CREATE INDEX "CreatorGalleryImage_profileId_sortOrder_idx" ON "CreatorGalleryImage"("profileId", "sortOrder");

-- CreateIndex
CREATE INDEX "CreatorAchievement_profileId_sortOrder_idx" ON "CreatorAchievement"("profileId", "sortOrder");

-- AddForeignKey
ALTER TABLE "CreatorFeaturedContent" ADD CONSTRAINT "CreatorFeaturedContent_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "PractitionerProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreatorGalleryImage" ADD CONSTRAINT "CreatorGalleryImage_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "PractitionerProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreatorAchievement" ADD CONSTRAINT "CreatorAchievement_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "PractitionerProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

