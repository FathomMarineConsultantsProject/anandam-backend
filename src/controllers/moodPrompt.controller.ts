import { Response } from "express";
import { AuthRequest } from "../middleware/auth.middleware";
import { claimMoodPrompt, dismissMoodPrompt } from "../services/moodPrompt.service";

const respond = (action: typeof claimMoodPrompt) =>
  async (req: AuthRequest, res: Response): Promise<any> => {
    const userId = req.user?.userId;
    if (!userId) {
      return res.status(401).json({ error: "Unauthorized access" });
    }
    try {
      return res.status(200).json({ status: "success", data: await action(userId) });
    } catch (error) {
      console.error("Mood prompt error:", error);
      return res.status(500).json({ error: "Mood check-in reminder is unavailable" });
    }
  };

export const claimPrompt = respond(claimMoodPrompt);
export const dismissPrompt = respond(dismissMoodPrompt);
