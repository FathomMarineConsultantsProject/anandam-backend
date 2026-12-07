CREATE TABLE "MoodPromptState" (
    "userId" TEXT NOT NULL,
    "lastPromptedAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MoodPromptState_pkey" PRIMARY KEY ("userId")
);

ALTER TABLE "MoodPromptState" ADD CONSTRAINT "MoodPromptState_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
