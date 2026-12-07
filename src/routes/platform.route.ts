import { Router } from "express";
import { UserRole } from "@prisma/client";
import { getMyTerms, getSettings, updateSettings } from "../controllers/platform.controller";
import * as admin from "../controllers/admin.controller";
import { getAnalytics, grantTokens } from "../controllers/adminInsights.controller";
import { authenticateToken } from "../middleware/auth.middleware";
import { requireRole } from "../middleware/role.middleware";

const router = Router();
router.use(authenticateToken);
router.get("/terms", getMyTerms);

const restricted = Router();
restricted.use(requireRole(UserRole.SUPER_ADMIN));
restricted.get("/settings", getSettings);
restricted.put("/settings", updateSettings);
restricted.get("/overview", admin.getOverview);
restricted.get("/users", admin.listUsers);
restricted.get("/users/:id", admin.getUser);
restricted.post("/users/:id/tokens", grantTokens);
restricted.get("/analytics", getAnalytics);
restricted.get("/practitioners", admin.listPractitioners);
restricted.get("/practitioners/:id", admin.getPractitioner);
restricted.get("/bookings", admin.listBookings);
restricted.get("/bookings/:id", admin.getBooking);
restricted.get("/payments", admin.listPayments);
restricted.get("/payments/:id", admin.getPayment);
restricted.post("/payments/:id/:action", admin.resolvePayment);
restricted.get("/earnings", admin.listEarnings);
restricted.get("/payouts", admin.listPayouts);
restricted.get("/payouts/:id", admin.getPayout);
restricted.post("/payouts/:id/:action", admin.actOnPayout);
restricted.get("/audit", admin.listAudit);
router.use("/admin", restricted);

export default router;
