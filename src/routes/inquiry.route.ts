import { Router } from "express";
import {
  acceptInquiry,
  cancelInquirySession,
  confirmInquirySession,
  declineInquiry,
  declineInquiryProposal,
  disputeInquiry,
  getInquiry,
  listInquiries,
  listMessages,
  payInquirySession,
  proposeInquiryTime,
  sendMessage,
} from "../controllers/inquiry.controller";

const router = Router();

router.get("/", listInquiries);
router.get("/:inquiryId", getInquiry);
router.get("/:inquiryId/messages", listMessages);
router.post("/:inquiryId/messages", sendMessage);
router.post("/:inquiryId/pay", payInquirySession);
router.post("/:inquiryId/cancel", cancelInquirySession);
router.post("/:inquiryId/accept", acceptInquiry);
router.post("/:inquiryId/proposals", proposeInquiryTime);
router.post("/:inquiryId/proposals/:proposalId/decline", declineInquiryProposal);
router.post("/:inquiryId/decline", declineInquiry);
router.post("/:inquiryId/confirm", confirmInquirySession);
router.post("/:inquiryId/dispute", disputeInquiry);

export default router;
