import { AuthRequest } from "../middleware/auth.middleware";
import {
  FREE_INTRO_MINUTES,
  FREE_INTRO_SCOPES,
  PlatformError,
  TOKEN_PRICE_INR,
  getPlatformSettings,
  hasUsedFreeIntro,
  prisma,
  serializable,
} from "../services/platform.service";
import { requireReason } from "../services/earnings.service";
import { audit } from "../services/records";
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

const NUMBERS = [
  ["platformFeePercent", 0, 100, 2, "Platform fee"],
  ["confirmationHours", 1, 336, 0, "Confirmation period"],
  ["proposalHours", 1, 336, 0, "Suggested time reply period"],
  ["freeCancellationHours", 0, 336, 0, "Free cancellation notice"],
  ["lateCancellationRefundPercent", 0, 100, 2, "Late cancellation refund"],
  ["earningsClearanceHours", 0, 720, 0, "Earnings clearance"],
  ["minimumPayoutTokens", 0.000001, 100000, 6, "Minimum cash-out"],
] as const;

export const updateSettings = handled(async (req, res) => {
  const actorId = currentUser(req);
  const input = req.body || {};
  const reason = requireReason(input.reason);
  const current = await getPlatformSettings();
  const data: Record<string, number | string | boolean> = {};
  for (const [name, min, max, places, label] of NUMBERS) {
    const raw = input[name] === undefined ? current[name] : input[name];
    const value = Number(raw);
    const scale = 10 ** places;
    if (raw === "" || raw === null || !Number.isFinite(value) || value < min || value > max || Math.abs(value * scale - Math.round(value * scale)) > 1e-6) {
      throw new PlatformError(422, name === "platformFeePercent" ? "INVALID_FEE" : "INVALID_SETTING",
        `${label} must be from ${min} to ${max}${places ? ` with no more than ${places} decimal places` : " in whole numbers"}.`);
    }
    data[name] = value;
  }
  const freeIntroEnabled = input.freeIntroEnabled ?? current.freeIntroEnabled;
  const freeIntroScope = input.freeIntroScope ?? current.freeIntroScope;
  if (typeof freeIntroEnabled !== "boolean" || !FREE_INTRO_SCOPES.includes(freeIntroScope)) {
    throw new PlatformError(422, "INVALID_FREE_INTRO", "Choose how the free intro session applies.");
  }
  Object.assign(data, { freeIntroEnabled, freeIntroScope, updatedById: actorId });
  const settings = await serializable(async (tx) => {
    const before = await getPlatformSettings(tx);
    await tx.platformSetting.upsert({ where: { id: "default" }, update: data, create: { id: "default", ...data } });
    const after = await getPlatformSettings(tx);
    await audit(tx, { actorId, action: "SETTINGS_UPDATED", targetType: "SETTINGS", targetId: "default", reason, before, after });
    return after;
  });
  res.json({ settings });
});
