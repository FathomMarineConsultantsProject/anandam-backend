import { Router } from "express";
import { authenticateToken } from "../middleware/auth.middleware";
import {
  listExperiences, mine, getExperience, createExperience, updateExperience,
  publishExperience, deleteExperience, likeExperience, presignExperienceImage,
  confirmExperienceImage, deleteExperienceImage, experiencePlaces,
} from "../controllers/experience.controller";

const router = Router();
// All three member roles use the same routes; no restrictive role middleware.
router.use(authenticateToken);
router.get("/", listExperiences);
router.get("/mine", mine); // must precede /:id
router.get("/places", experiencePlaces);
router.post("/", createExperience);
router.get("/:id", getExperience);
router.patch("/:id", updateExperience);
router.post("/:id/publish", publishExperience);
router.delete("/:id", deleteExperience);
router.post("/:id/like", likeExperience);
router.post("/:id/images/presign", presignExperienceImage);
router.post("/:id/images/confirm", confirmExperienceImage);
router.delete("/:id/images/:imageId", deleteExperienceImage);
export default router;
