import type { NotificationType, Prisma } from "@prisma/client";

type Tx = Prisma.TransactionClient;

export function notify(
  tx: Tx,
  userId: string,
  type: NotificationType,
  title: string,
  message: string,
  entityId: string | null,
  entityType = "MARKETPLACE_ENQUIRY"
) {
  return tx.notification.create({ data: { userId, type, title, message, entityType, entityId } });
}

export async function notifyAdmins(tx: Tx, type: NotificationType, title: string, message: string, entityType: string, entityId: string) {
  const admins = await tx.user.findMany({ where: { role: "SUPER_ADMIN" }, select: { id: true } });
  if (!admins.length) return;
  await tx.notification.createMany({
    data: admins.map((admin) => ({ userId: admin.id, type, title, message, entityType, entityId })),
  });
}

export function addEvent(tx: Tx, enquiryId: string, actorId: string | null | undefined, type: string, detail?: string) {
  return tx.bookingEvent.create({ data: { enquiryId, actorId: actorId || null, type, detail: detail || null } });
}

export function ledger(
  tx: Tx,
  entry: { type: string; userId: string; paymentId?: string; payoutId?: string; actorId?: string; tokens: Prisma.Decimal.Value }
) {
  return tx.marketplaceLedgerEntry.create({ data: entry });
}

export function audit(
  tx: Tx,
  entry: { actorId: string; action: string; targetType: string; targetId: string; reason: string; before?: unknown; after?: unknown }
) {
  const json = (value: unknown) => (value === undefined || value === null ? undefined : JSON.parse(JSON.stringify(value)));
  return tx.adminAuditLog.create({ data: { ...entry, before: json(entry.before), after: json(entry.after) } });
}
