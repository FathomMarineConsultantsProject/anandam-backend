import crypto from "crypto";
import { Router } from "express";
import { recordLiveSnapshot } from "../controllers/superadmin/overview";
import { sweep } from "../services/booking.service";
import { processGifts } from "../services/gift.service";
import { handled } from "../utils/handled";

const router = Router();

const matches = (given: string, expected: string) => {
  const left = Buffer.from(given);
  const right = Buffer.from(expected);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
};

router.get("/sweep", handled(async (req, res) => {
  const secret = process.env.CRON_SECRET;
  if (!secret || !matches(req.headers.authorization || "", `Bearer ${secret}`)) {
    res.status(401).json({ message: "Unauthorized" });
    return;
  }
  await recordLiveSnapshot();
  const gifts = await processGifts({ limit: 100 });
  res.json({ ...(await sweep(undefined, 100)), gifts });
}));

export default router;
