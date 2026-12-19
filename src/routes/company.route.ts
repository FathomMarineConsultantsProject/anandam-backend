import { Router } from "express";
import * as admin from "../controllers/companyAdmin.controller";
import { createProposal, getPlans, joinCompany, joinPreview, leaveCompany, myCompany, quote } from "../controllers/company.controller";
import { authenticateToken } from "../middleware/auth.middleware";

const router = Router();

router.get("/plans", getPlans);
router.post("/quote", quote);
router.post("/proposals", createProposal);
router.get("/join/:code", joinPreview);
router.post("/join", authenticateToken, joinCompany);
router.post("/leave", authenticateToken, leaveCompany);
router.get("/me", authenticateToken, myCompany);

const manage = Router();
manage.use(authenticateToken);
manage.post("/activate", admin.activateAdmin);
manage.get("/overview", admin.overview);
manage.get("/users", admin.listUsers);
manage.get("/users/:id", admin.getUser);
manage.post("/users/:id/suspend", admin.suspendUser);
manage.post("/users/:id/reactivate", admin.reactivateUser);
manage.delete("/users/:id", admin.removeUser);
manage.get("/reports", admin.reports);
manage.get("/reports/history", admin.history);
manage.get("/reports/download", admin.downloadReport);
manage.get("/reports/:period", admin.monthReport);
manage.get("/reports/:period/download", admin.downloadMonthReport);
manage.get("/tokens", admin.tokenSummary);
manage.get("/tokens/allocations", admin.listAllocations);
manage.get("/tokens/allocations/export", admin.exportAllocations);
manage.get("/tokens/allocations/:id", admin.getAllocation);
manage.post("/tokens/allocate", admin.allocateTokens);
manage.get("/tokens/requests", admin.listTokenRequests);
manage.post("/tokens/requests", admin.requestTokens);
manage.get("/invites", admin.listInvites);
manage.post("/invites", admin.sendInvites);
manage.post("/invites/:id/resend", admin.resendInvite);
manage.get("/invites/:id", admin.getInvite);
manage.post("/invites/:id/cancel", admin.cancelInvite);
manage.post("/invites/:id/revoke", admin.cancelInvite);
manage.get("/plan", admin.getPlan);
manage.patch("/profile", admin.updateProfile);
manage.get("/invite-link", admin.getInviteLink);
manage.post("/invite-link/regenerate", admin.regenerateInviteLink);

router.use("/admin", manage);

export default router;
