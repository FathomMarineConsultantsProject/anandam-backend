import {
  Router,
} from "express";

import {
  createMoodLog,
  getMyMoodHistory,
  getMoodLogById,
} from "../controllers/mood.controller";

import {
  claimPrompt,
  dismissPrompt,
} from "../controllers/moodPrompt.controller";

import {
  authenticateToken,
} from "../middleware/auth.middleware";

import {
  allowQuickMoodCheckinOrSiteAccess,
  allowQuickMoodHistoryOrSiteAccess,
  requireSiteAccess,
} from "../middleware/siteAccess.middleware";


const router =
  Router();


router.post("/prompt/claim", authenticateToken, claimPrompt);
router.post("/prompt/dismiss", authenticateToken, dismissPrompt);


// QUICK is free; FULL requires site access.
router.post(
  "/log",
  authenticateToken,
  allowQuickMoodCheckinOrSiteAccess,
  createMoodLog
);


// QUICK history is free; full/all history requires access.
router.get(
  "/history",
  authenticateToken,
  allowQuickMoodHistoryOrSiteAccess,
  getMyMoodHistory
);


// Individual mood details belong to the full Mood feature.
router.get(
  "/:id",
  authenticateToken,
  requireSiteAccess,
  getMoodLogById
);


export default router;
