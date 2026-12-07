import { prisma } from "./platform.service";

export const ONLINE_WINDOW_MS = 90000;

export async function markSeen(userId: string) {
  const lastSeenAt = new Date();
  try {
    await prisma.userPresence.upsert({ where: { userId }, update: { lastSeenAt }, create: { userId, lastSeenAt } });
  } catch (error) {
    console.error("presence update:", error);
  }
}

export async function isOnline(userId: string): Promise<boolean | null> {
  try {
    const seen = await prisma.userPresence.findUnique({ where: { userId } });
    return Boolean(seen && Date.now() - seen.lastSeenAt.getTime() < ONLINE_WINDOW_MS);
  } catch (error) {
    console.error("presence read:", error);
    return null;
  }
}
