import { Router } from "express";
import {
  cancelGift, claimGift, createGift, getGift, giftOptions, giftRecipients, myTokenRequests, openGift, receivedGifts, requestMoreTokens, sentGifts,
} from "../controllers/gift.controller";
import { authenticateToken } from "../middleware/auth.middleware";

const router = Router();

router.use(authenticateToken);

router.get("/options", giftOptions);
router.get("/recipients", giftRecipients);
router.get("/sent", sentGifts);
router.get("/received", receivedGifts);
router.get("/token-requests", myTokenRequests);
router.post("/token-requests", requestMoreTokens);
router.post("/", createGift);
router.get("/:id", getGift);
router.post("/:id/open", openGift);
router.post("/:id/claim", claimGift);
router.post("/:id/cancel", cancelGift);

export default router;
