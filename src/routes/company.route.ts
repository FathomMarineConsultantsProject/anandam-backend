import { Router } from "express";
import { createProposal, joinCompany, myCompany } from "../controllers/company.controller";
import { authenticateToken } from "../middleware/auth.middleware";

const router = Router();
router.post("/proposals", createProposal);
router.post("/join", authenticateToken, joinCompany);
router.get("/me", authenticateToken, myCompany);

export default router;
