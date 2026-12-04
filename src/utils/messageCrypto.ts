import crypto from "crypto";
import type { NextFunction, Request, Response } from "express";

const PREFIX = "enc:v1:";
const FIELD_CONTEXT = "marketplace-field";

export class EncryptionUnavailableError extends Error {
  statusCode = 503;
  constructor() {
    super("Secure messaging is not configured on the server yet.");
    this.name = "EncryptionUnavailableError";
  }
}

const getKey = (): Buffer => {
  const key = process.env.MESSAGE_ENCRYPTION_KEY || "";
  if (!/^[a-fA-F0-9]{64}$/.test(key)) throw new EncryptionUnavailableError();
  return Buffer.from(key, "hex");
};

const seal = (plainText: string, context: string): string => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getKey(), iv);
  cipher.setAAD(Buffer.from(context, "utf8"));
  const encrypted = Buffer.concat([cipher.update(plainText, "utf8"), cipher.final()]);
  return PREFIX + [iv, cipher.getAuthTag(), encrypted].map((part) => part.toString("base64")).join(".");
};

const open = (value: string, context: string): string => {
  const [iv, tag, encrypted] = value.slice(PREFIX.length).split(".").map((part) => Buffer.from(part, "base64"));
  const decipher = crypto.createDecipheriv("aes-256-gcm", getKey(), iv, { authTagLength: 16 });
  decipher.setAAD(Buffer.from(context, "utf8"));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
};

export const messageContext = (enquiryId: string, senderId: string) => `chat:${enquiryId}:${senderId}`;

export const sealMessage = (plainText: string, context: string) => seal(plainText, context);

export const openMessage = (value: string, context: string): string => {
  try {
    return open(value, context);
  } catch (error) {
    console.error("Unable to decrypt a message:", error instanceof Error ? error.name : error);
    return "This message could not be decrypted.";
  }
};

export const sealField = (value: string | null): string | null =>
  value === null ? null : seal(value, FIELD_CONTEXT);

export const openFields = <T>(payload: T): T => {
  if (payload === undefined) return payload;
  return JSON.parse(JSON.stringify(payload), (_key, value) => {
    if (typeof value !== "string" || !value.startsWith(PREFIX)) return value;
    try {
      return open(value, FIELD_CONTEXT);
    } catch {
      return value;
    }
  });
};

export const revealEncryptedFields = (_req: Request, res: Response, next: NextFunction) => {
  const send = res.json.bind(res);
  res.json = (body: unknown) => send(openFields(body));
  next();
};
