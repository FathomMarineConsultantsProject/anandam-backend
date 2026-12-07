import { Router } from "express";
import { listPublishedResorts, getPublishedResort, getPublishedResortContact } from "../controllers/resortPublic.controller";
import { authenticateToken } from "../middleware/auth.middleware";
import { listPublishedResortEvents, getPublishedResortEvent } from "../controllers/resortPublicEvents.controller";

const router = Router();

router.get("/", listPublishedResorts);

// Define these BEFORE /:slug so "events" isn't mistaken for a resort slug.
router.get("/events", listPublishedResortEvents);
router.get("/events/:eventId", getPublishedResortEvent);

router.get("/:slug/contact", authenticateToken, getPublishedResortContact);
router.get("/:slug", getPublishedResort);

export default router;
