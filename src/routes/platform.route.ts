import { Router } from "express";
import { UserRole } from "@prisma/client";
import { getMyTerms, getSettings, updateSettings } from "../controllers/platform.controller";
import * as admin from "../controllers/admin.controller";
import { getAnalytics } from "../controllers/adminInsights.controller";
import * as bookings from "../controllers/superadmin/bookings";
import * as catalog from "../controllers/superadmin/catalog";
import * as fleet from "../controllers/superadmin/fleet";
import { listGiftTokenRequests, resolveGiftTokenRequest } from "../controllers/gift.controller";
import * as invitations from "../controllers/superadmin/invitations";
import * as money from "../controllers/superadmin/money";
import * as overview from "../controllers/superadmin/overview";
import * as people from "../controllers/superadmin/people";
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
restricted.get("/overview/live", overview.getLive);
restricted.get("/overview/activity", overview.getActivity);
restricted.get("/analytics", getAnalytics);
restricted.get("/analytics/growth", overview.getGrowth);
restricted.get("/analytics/engagement", overview.getEngagement);
restricted.get("/analytics/marketplace", overview.getMarketplaceAnalytics);
restricted.get("/analytics/providers", overview.getProviderAnalytics);

restricted.get("/users", people.listUsers);
restricted.get("/users/export", people.exportUsers);
restricted.post("/users/bulk/tokens", people.bulkGrantTokens);
restricted.post("/users/bulk/status", people.bulkChangeStatus);
restricted.post("/users/assign-company", people.assignCompany);
restricted.get("/users/:id", people.getUser);
restricted.delete("/users/:id", people.deleteUser);
restricted.post("/users/:id/tokens", people.grantTokens);
restricted.patch("/users/:id/status", people.changeUserStatus);
restricted.delete("/users/:id/company", people.removeCompanyFromUser);

restricted.get("/resorts", catalog.listResorts);
restricted.get("/resorts/export", catalog.exportResorts);
restricted.get("/resorts/:id", catalog.getResort);

restricted.get("/programmes", catalog.listProgrammes);
restricted.get("/programmes/export", catalog.exportProgrammes);
restricted.get("/programmes/:id", catalog.getProgramme);
restricted.get("/programmes/:id/enrolments", catalog.listEnrolments);

restricted.get("/invitations", invitations.listInvitations);
restricted.post("/invitations", invitations.sendInvitation);
restricted.get("/invitations/:id", invitations.getInvitation);
restricted.post("/invitations/:id/resend", invitations.resendInvitation);
restricted.post("/invitations/:id/cancel", invitations.cancelInvitation);

restricted.get("/companies", fleet.listCompanies);
restricted.post("/companies", fleet.createCompany);
restricted.get("/companies/export", fleet.exportCompanies);
restricted.get("/companies/:id", fleet.getCompany);
restricted.patch("/companies/:id", fleet.updateCompany);
restricted.delete("/companies/:id", fleet.deleteCompany);
restricted.patch("/companies/:id/status", fleet.changeCompanyStatus);
restricted.get("/companies/:id/users", fleet.listCompanyUsers);
restricted.post("/companies/:id/users", fleet.addCompanyUsers);
restricted.delete("/companies/:id/users", fleet.removeCompanyUsers);
restricted.post("/companies/:id/invite-link/regenerate", fleet.regenerateCompanyLink);
restricted.post("/companies/:id/admin/resend", fleet.resendAdminActivation);
restricted.post("/companies/:id/tokens", fleet.topUpCompanyTokens);
restricted.get("/company-token-requests", fleet.listTokenRequests);
restricted.post("/company-token-requests/:id/resolve", fleet.resolveTokenRequest);
restricted.get("/gift-token-requests", listGiftTokenRequests);
restricted.post("/gift-token-requests/:id/resolve", resolveGiftTokenRequest);
restricted.get("/fleet-care/plans", fleet.getFleetPlans);
restricted.put("/fleet-care/plans", fleet.updateFleetPlans);
restricted.patch("/fleet-care/plans/:plan", fleet.updateFleetPlan);

restricted.get("/proposals", fleet.listProposals);
restricted.get("/proposals/export", fleet.exportProposals);
restricted.get("/proposals/:id", fleet.getProposal);
restricted.patch("/proposals/:id", fleet.updateProposal);

restricted.get("/invoices", money.listInvoices);
restricted.post("/invoices", money.createInvoice);
restricted.get("/invoices/export", money.exportInvoices);
restricted.get("/invoices/:id/pdf", money.downloadInvoice);
restricted.get("/billing-settings", money.getBillingSettings);
restricted.put("/billing-settings", money.updateBillingSettings);
restricted.get("/sales", money.listSales);
restricted.get("/sales/monthly", money.monthlySales);
restricted.get("/sales/export", money.exportSales);
restricted.get("/credit-notes", money.listCreditNotes);
restricted.post("/credit-notes", money.createCreditNote);
restricted.get("/expenses", money.listExpenses);
restricted.post("/expenses", money.createExpense);
restricted.get("/receipts", money.listReceipts);
restricted.post("/receipts", money.createReceipt);
restricted.get("/profit-loss", money.getProfitAndLoss);
restricted.get("/profit-loss/export", money.exportProfitAndLoss);

restricted.get("/practitioners", admin.listPractitioners);
restricted.get("/practitioners/:id", admin.getPractitioner);
restricted.get("/bookings", bookings.bookingList, admin.listBookings);
restricted.get("/bookings/:id", bookings.bookingDetail, admin.getBooking);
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
