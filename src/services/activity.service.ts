import { prisma } from "./platform.service";

export async function recordActivity(entry: {
  type: string;
  title: string;
  detail: string;
  location?: string | null;
  featureKey?: string | null;
  userId?: string | null;
}) {
  try {
    await prisma.activityEvent.create({ data: entry });
  } catch (error) {
    console.error("activity record:", error);
  }
}
