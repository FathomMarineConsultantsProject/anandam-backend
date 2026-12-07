import { Router } from "express";
import { markSeen } from "../services/presence.service";
import { handled } from "../utils/handled";

const router = Router();

router.post("/", handled(async (req, res) => {
  await markSeen(req.user.userId);
  res.status(204).end();
}));

export default router;
