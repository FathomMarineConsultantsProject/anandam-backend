import { Response } from "express";
import { AuthRequest } from "../middleware/auth.middleware";
import { PlatformError } from "../services/platform.service";
import { ResortApiError } from "../services/resortManagement.service";
import { TokenServiceError } from "../services/token.service";
import { EncryptionUnavailableError } from "./messageCrypto";

export function handled(run: (req: AuthRequest, res: Response) => Promise<unknown>) {
  return async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      await run(req, res);
    } catch (error) {
      if (res.headersSent) return;
      if (error instanceof PlatformError || error instanceof ResortApiError) {
        res.status(error.statusCode).json({ code: error.code, message: error.message, ...(error instanceof PlatformError ? error.details : {}) });
        return;
      }
      if (error instanceof TokenServiceError) {
        res.status(error.statusCode).json({ code: error.code, message: error.message, ...error.details });
        return;
      }
      if (error instanceof EncryptionUnavailableError) {
        res.status(error.statusCode).json({ code: "ENCRYPTION_UNAVAILABLE", message: error.message });
        return;
      }
      console.error(`${req.method} ${req.originalUrl}:`, error);
      res.status(500).json({ code: "INTERNAL_SERVER_ERROR", message: "Something went wrong. Please try again." });
    }
  };
}
