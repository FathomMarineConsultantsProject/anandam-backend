import { MarketplacePaymentStatus } from "@prisma/client";
import { AuthRequest } from "../middleware/auth.middleware";
import {
  FREE_INTRO_MINUTES,
  FREE_INTRO_SCOPES,
  PlatformError,
  TOKEN_PRICE_INR,
  getPlatformSettings,
  hasUsedFreeIntro,
  prisma,
  refundPayment,
  releasePayment,
  serializable,
} from "../services/platform.service";
import { getTokenBalance, tokenNumber } from "../services/token.service";
import { handled } from "../utils/handled";

function currentUser(req: AuthRequest) {
  const userId = req.user?.userId;
  if (!userId) throw new PlatformError(401, "UNAUTHORIZED", "Please sign in.");
  return userId;
}

export const getMyTerms = handled(async (req, res) => {
  const userId = currentUser(req);
  const practitionerId = typeof req.query.practitionerId === "string" ? req.query.practitionerId : undefined;
  const settings = await getPlatformSettings();
  const [used, balance] = await Promise.all([
    hasUsedFreeIntro(prisma, userId, practitionerId),
    getTokenBalance(userId),
  ]);
  res.json({
    freeIntro: {
      enabled: settings.freeIntroEnabled,
      eligible: settings.freeIntroEnabled && !used,
      minutes: FREE_INTRO_MINUTES,
      scope: settings.freeIntroScope,
    },
    tokenPriceInr: TOKEN_PRICE_INR,
    tokenBalance: tokenNumber(balance),
  });
});

export const getSettings = handled(async (_req, res) => {
  res.json({ settings: await getPlatformSettings() });
});

export const updateSettings = handled(async (req, res) => {
  const userId = currentUser(req);
  const { platformFeePercent, freeIntroEnabled, freeIntroScope } = req.body || {};
  const fee = Number(platformFeePercent);
  if (platformFeePercent === "" || platformFeePercent === null || !Number.isFinite(fee) || fee < 0 || fee > 100) {
    throw new PlatformError(422, "INVALID_FEE", "Platform fee must be a percentage from 0 to 100.");
  }
  if (Math.abs(fee * 100 - Math.round(fee * 100)) > 1e-7) {
    throw new PlatformError(422, "INVALID_FEE", "Use no more than two decimal places for the platform fee.");
  }
  if (typeof freeIntroEnabled !== "boolean" || !FREE_INTRO_SCOPES.includes(freeIntroScope)) {
    throw new PlatformError(422, "INVALID_FREE_INTRO", "Choose how the free intro session applies.");
  }
  const data = { platformFeePercent: fee, freeIntroEnabled, freeIntroScope, updatedById: userId };
  await prisma.platformSetting.upsert({ where: { id: "default" }, update: data, create: { id: "default", ...data } });
  res.json({ settings: await getPlatformSettings() });
});

export const listPayments = handled(async (req, res) => {
  const status = Object.values(MarketplacePaymentStatus).find((value) => value === req.query.status);
  const [payments, totals] = await Promise.all([
    prisma.marketplacePayment.findMany({
      where: status ? { status } : {},
      include: {
        payer: { select: { fullName: true, email: true } },
        providerUser: { select: { fullName: true, email: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 100,
    }),
    prisma.marketplacePayment.groupBy({
      by: ["status"],
      _sum: { amount: true, platformAmount: true, providerAmount: true },
    }),
  ]);
  res.json({ payments, totals });
});

export const resolvePayment = handled(async (req, res) => {
  const action = String(req.params.action);
  if (action !== "release" && action !== "refund") throw new PlatformError(404, "NOT_FOUND", "Unknown payment action.");
  const payment = await serializable(async (tx) => {
    const current = await tx.marketplacePayment.findUnique({ where: { id: String(req.params.paymentId) } });
    if (!current) throw new PlatformError(404, "PAYMENT_NOT_FOUND", "Payment not found.");
    if (current.status !== "HELD") throw new PlatformError(409, "PAYMENT_SETTLED", "Only a held payment can be changed.");
    return action === "release" ? releasePayment(tx, current.id) : refundPayment(tx, current.id);
  });
  res.json({ payment });
});
