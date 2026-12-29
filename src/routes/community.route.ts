import { Router } from "express";
import { UserRole } from "@prisma/client";
import { authenticateToken } from "../middleware/auth.middleware";
import { requireRole } from "../middleware/role.middleware";
import {
  communityHome, communityUploadUrl, createStory, deleteStory, getStory, likeStory, listCelebrations, listStories, myStories, sendWish, sharedStory,
  storyOptions, updateStory, withdrawWish,
} from "../controllers/community.controller";
import {
  adminCreateContest, adminListContests, adminListEntries, adminSetEntryStatus, adminUpdateContest, createEntry, deleteEntry, getContest, getLeaderboard,
  listEntries, myEntries, myVotes, unvoteEntry, voteEntry,
} from "../controllers/communityContest.controller";
import {
  adminCreateCelebration, adminDeleteCelebration, adminListCelebrations, adminUpdateCelebration,
} from "../controllers/communityAdmin.controller";

const router = Router();

router.get("/stories/shared/:token", sharedStory);

router.use(authenticateToken);

router.get("/", communityHome);
router.post("/uploads/url", communityUploadUrl);

router.get("/stories/options", storyOptions);
router.get("/stories/mine", myStories);
router.get("/stories", listStories);
router.post("/stories", createStory);
router.get("/stories/:id", getStory);
router.patch("/stories/:id", updateStory);
router.delete("/stories/:id", deleteStory);
router.post("/stories/:id/like", likeStory);

router.get("/contest", getContest);
router.get("/contest/leaderboard", getLeaderboard);
router.get("/contest/entries/mine", myEntries);
router.get("/contest/entries", listEntries);
router.post("/contest/entries", createEntry);
router.delete("/contest/entries/:id", deleteEntry);
router.post("/contest/entries/:id/vote", voteEntry);
router.delete("/contest/entries/:id/vote", unvoteEntry);
router.get("/contest/votes/mine", myVotes);

router.get("/celebrations", listCelebrations);
router.post("/celebrations/:id/wish", sendWish);
router.delete("/celebrations/:id/wish", withdrawWish);

const admin = Router();
admin.use(requireRole(UserRole.SUPER_ADMIN));
admin.get("/contests", adminListContests);
admin.post("/contests", adminCreateContest);
admin.patch("/contests/:id", adminUpdateContest);
admin.get("/contests/:id/entries", adminListEntries);
admin.patch("/entries/:id", adminSetEntryStatus);
admin.get("/celebrations", adminListCelebrations);
admin.post("/celebrations", adminCreateCelebration);
admin.patch("/celebrations/:id", adminUpdateCelebration);
admin.delete("/celebrations/:id", adminDeleteCelebration);
router.use("/admin", admin);

export default router;
