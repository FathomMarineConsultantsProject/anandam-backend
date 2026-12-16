import { Router } from "express";
import * as programmes from "../controllers/programme.controller";
import { authenticateToken } from "../middleware/auth.middleware";

const router = Router();
router.use(authenticateToken);
router.get("/", programmes.listPublishedProgrammes);
router.get("/mine", programmes.listMyProgrammes);
router.post("/", programmes.createProgramme);
router.patch("/:id", programmes.updateProgramme);
router.post("/:id/enrol", programmes.enrol);
router.delete("/:id/enrol", programmes.cancelEnrolment);

export default router;
