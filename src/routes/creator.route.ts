import { Router } from "express";
import {
  cancelCreatorInvite, creatorCategories, creatorInviteByToken, getCreator, inviteOptions, listCreators, myCreator, myCreatorInvites, previewInvite, publishMyCreator,
  resendCreatorInvite, saveMyCreator, sendCreatorInvites, setMyCreatorVisibility,
} from "../controllers/creator.controller";
import {
  addAchievement, addFeatured, creatorConfirmUpload, creatorUploadUrl, deleteAchievement, deleteFeatured, deleteGalleryImage, updateAchievement, updateFeatured,
} from "../controllers/creatorProfile.controller";
import { authenticateToken } from "../middleware/auth.middleware";
import { requireSiteAccess } from "../middleware/siteAccess.middleware";

export const creatorSelfRouter = Router();

creatorSelfRouter.get("/", myCreator);
creatorSelfRouter.patch("/", saveMyCreator);
creatorSelfRouter.post("/publish", publishMyCreator);
creatorSelfRouter.post("/submit", publishMyCreator);
creatorSelfRouter.post("/visibility", setMyCreatorVisibility);
creatorSelfRouter.post("/featured", addFeatured);
creatorSelfRouter.patch("/featured/:id", updateFeatured);
creatorSelfRouter.delete("/featured/:id", deleteFeatured);
creatorSelfRouter.post("/achievements", addAchievement);
creatorSelfRouter.patch("/achievements/:id", updateAchievement);
creatorSelfRouter.delete("/achievements/:id", deleteAchievement);
creatorSelfRouter.post("/uploads/url", creatorUploadUrl);
creatorSelfRouter.post("/uploads/confirm", creatorConfirmUpload);
creatorSelfRouter.delete("/gallery/:id", deleteGalleryImage);

const router = Router();

router.get("/invites/token/:token", creatorInviteByToken);

router.use(authenticateToken);

router.get("/invites/options", inviteOptions);
router.post("/invites/preview", previewInvite);
router.get("/invites", myCreatorInvites);
router.post("/invites", sendCreatorInvites);
router.post("/invites/:id/resend", resendCreatorInvite);
router.post("/invites/:id/cancel", cancelCreatorInvite);

router.use("/me", creatorSelfRouter);

router.get("/categories", requireSiteAccess, creatorCategories);
router.get("/", requireSiteAccess, listCreators);
router.get("/:slug", requireSiteAccess, getCreator);

export default router;
