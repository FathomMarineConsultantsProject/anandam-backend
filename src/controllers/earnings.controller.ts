import { sweepQuietly } from "../services/booking.service";
import { earningsSummary, presentPayout, requestPayout } from "../services/earnings.service";
import { getPlatformSettings, prisma } from "../services/platform.service";
import { handled } from "../utils/handled";

export const getEarnings = handled(async (req, res) => {
  const userId = req.user.userId;
  await sweepQuietly(userId);
  const [summary, settings, payments, payouts] = await Promise.all([
    earningsSummary(prisma, userId),
    getPlatformSettings(),
    prisma.marketplacePayment.findMany({
      where: { providerUserId: userId },
      orderBy: { createdAt: "desc" },
      take: 100,
      select: {
        id: true, status: true, destination: true, amount: true, refundedAmount: true, feePercent: true, platformAmount: true,
        providerAmount: true, tokenRateInr: true, createdAt: true, releasedAt: true, availableAt: true, disputedAt: true, enquiryId: true,
        payer: { select: { fullName: true } },
      },
    }),
    prisma.payoutRequest.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 100 }),
  ]);
  res.json({
    summary,
    policy: {
      platformFeePercent: settings.platformFeePercent,
      earningsClearanceHours: settings.earningsClearanceHours,
      minimumPayoutTokens: settings.minimumPayoutTokens,
    },
    payments,
    payouts: payouts.map((item) => presentPayout(item, false)),
  });
});

export const createPayout = handled(async (req, res) => {
  const payout = await requestPayout(req.user.userId, req.body);
  res.status(201).json({ payout: presentPayout(payout, false) });
});
