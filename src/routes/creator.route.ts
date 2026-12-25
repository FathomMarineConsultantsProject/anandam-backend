import { Router } from "express";
import {
  cancelCreatorInvite, creatorCategories, creatorInviteByToken, getCreator, inviteOptions, listCreators, myCreator, myCreatorInvites, previewInvite, publishMyCreator,
  resendCreatorInvite, saveMyCreator, sendCreatorInvites, setMyCreatorVisibility,
} from "../controllers/creator.controller";
import { authenticateToken } from "../middleware/auth.middleware";
import { requireSiteAccess } from "../middleware/siteAccess.middleware";

const router = Router();

router.get("/invites/token/:token", creatorInviteByToken);

router.use(authenticateToken);

router.get("/invites/options", inviteOptions);
router.post("/invites/preview", previewInvite);
router.get("/invites", myCreatorInvites);
router.post("/invites", sendCreatorInvites);
router.post("/invites/:id/resend", resendCreatorInvite);
router.post("/invites/:id/cancel", cancelCreatorInvite);

router.get("/me", myCreator);
router.patch("/me", saveMyCreator);
router.post("/me/publish", publishMyCreator);
router.post("/me/visibility", setMyCreatorVisibility);

router.get("/categories", requireSiteAccess, creatorCategories);
router.get("/", requireSiteAccess, listCreators);
router.get("/:slug", requireSiteAccess, getCreator);

export default router;
