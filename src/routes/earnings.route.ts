import { Router } from "express";
import { createPayout, getEarnings } from "../controllers/earnings.controller";
import { authenticateToken } from "../middleware/auth.middleware";

const router = Router();
router.use(authenticateToken);

router.get("/", getEarnings);
router.post("/payouts", createPayout);

export default router;
