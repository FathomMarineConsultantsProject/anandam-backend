import { Router } from "express";
import {
  acceptFamilyInvite,
  createFamily,
  createFamilyInvite,
  deleteFamily,
  getMyFamily,
  getReceivedTokens,
  previewFamilyInvite,
  removeFamilyMember,
  renameFamily,
  revokeFamilyInvite,
  sendFamilyTokens,
  setMemberPermissions,
} from "../controllers/family.controller";
import { authenticateToken } from "../middleware/auth.middleware";

const router = Router();

router.get("/join/:token", previewFamilyInvite);

router.use(authenticateToken);
router.get("/me", getMyFamily);
router.post("/", createFamily);
router.patch("/", renameFamily);
router.delete("/", deleteFamily);
router.post("/invites", createFamilyInvite);
router.delete("/invites/:inviteId", revokeFamilyInvite);
router.post("/join/:token", acceptFamilyInvite);
router.delete("/members/:memberId", removeFamilyMember);
router.patch("/members/:memberId/permissions", setMemberPermissions);
router.post("/tokens/send", sendFamilyTokens);
router.get("/tokens/received", getReceivedTokens);

export default router;
