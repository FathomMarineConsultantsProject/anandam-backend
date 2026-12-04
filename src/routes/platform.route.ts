import { Router } from "express";
import { UserRole } from "@prisma/client";
import {
  getMyTerms,
  getSettings,
  listPayments,
  resolvePayment,
  updateSettings,
} from "../controllers/platform.controller";
import { authenticateToken } from "../middleware/auth.middleware";
import { requireRole } from "../middleware/role.middleware";

const router = Router();
router.use(authenticateToken);
router.get("/terms", getMyTerms);

const admin = Router();
admin.use(requireRole(UserRole.SUPER_ADMIN));
admin.get("/settings", getSettings);
admin.put("/settings", updateSettings);
admin.get("/payments", listPayments);
admin.post("/payments/:paymentId/:action", resolvePayment);
router.use("/admin", admin);

export default router;
