import { Prisma, PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

const HOUR_MS = 60 * 60 * 1000;
const DEFAULT_HOURS = 4;
const MIN_HOURS = 3;
const MAX_HOURS = 4;

export const moodPromptIntervalHours = (
  value: string | undefined = process.env.MOOD_PROMPT_INTERVAL_HOURS
): number => {
  const hours = Number(value);
  if (!value || !Number.isFinite(hours)) return DEFAULT_HOURS;
  return Math.min(Math.max(hours, MIN_HOURS), MAX_HOURS);
};

const answer = (show: boolean, since: Date, intervalHours: number) => ({
  show,
  intervalHours,
  nextEligibleAt: new Date(since.getTime() + intervalHours * HOUR_MS),
});

export const claimMoodPrompt = async (userId: string, now = new Date()) => {
  const intervalHours = moodPromptIntervalHours();
  const cutoff = new Date(now.getTime() - intervalHours * HOUR_MS);

  const recentLog = await prisma.moodLog.findFirst({
    where: { userId, loggedAt: { gt: cutoff } },
    orderBy: { loggedAt: "desc" },
    select: { loggedAt: true },
  });
  if (recentLog) return answer(false, recentLog.loggedAt, intervalHours);

  const claimed = await prisma.moodPromptState.updateMany({
    where: { userId, lastPromptedAt: { lte: cutoff } },
    data: { lastPromptedAt: now },
  });
  if (claimed.count === 1) return answer(true, now, intervalHours);

  try {
    await prisma.moodPromptState.create({ data: { userId, lastPromptedAt: now } });
    return answer(true, now, intervalHours);
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") {
      throw error;
    }
  }

  const state = await prisma.moodPromptState.findUnique({ where: { userId } });
  return answer(false, state?.lastPromptedAt ?? now, intervalHours);
};

export const dismissMoodPrompt = async (userId: string, now = new Date()) => {
  await prisma.moodPromptState.upsert({
    where: { userId },
    create: { userId, lastPromptedAt: now },
    update: { lastPromptedAt: now },
  });
  return answer(false, now, moodPromptIntervalHours());
};
