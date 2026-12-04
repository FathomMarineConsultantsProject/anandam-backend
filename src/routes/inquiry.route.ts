import { Router } from "express";
import {
  cancelInquirySession,
  getInquiry,
  listInquiries,
  listMessages,
  payInquirySession,
  sendMessage,
} from "../controllers/inquiry.controller";

const router = Router();

router.get("/", listInquiries);
router.get("/:inquiryId", getInquiry);
router.get("/:inquiryId/messages", listMessages);
router.post("/:inquiryId/messages", sendMessage);
router.post("/:inquiryId/pay", payInquirySession);
router.post("/:inquiryId/cancel", cancelInquirySession);

export default router;
