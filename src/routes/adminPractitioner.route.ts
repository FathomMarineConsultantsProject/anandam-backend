import express from "express";

import {
  getPractitionerForReview,
  getReviewDocumentDownloadUrl,
  listPractitionersForReview,
  moderatePractitioner,
} from "../controllers/adminPractitioner.controller";

// Mounted in index.ts behind authenticateToken + requireRole(SUPER_ADMIN).
const router = express.Router();

router.get("/", listPractitionersForReview);
router.get("/:practitionerId", getPractitionerForReview);
router.get(
  "/:practitionerId/documents/:documentId/download-url",
  getReviewDocumentDownloadUrl
);
router.patch("/:practitionerId/approval", moderatePractitioner);

export default router;
