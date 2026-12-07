import { Router } from "express";
import { getQuote, getSlots, postBooking } from "../controllers/booking.controller";

const router = Router();

router.get("/quote", getQuote);
router.get("/slots", getSlots);
router.post("/", postBooking);

export default router;
