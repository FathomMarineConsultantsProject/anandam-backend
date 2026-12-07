const LOCAL_PART = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const TLD = /^(?:[A-Za-z]{2,63}|xn--[A-Za-z0-9-]{2,59})$/;

export function normalizeEmail(value: unknown) {
  return String(value ?? "").trim().toLowerCase();
}

export function emailProblem(value: unknown): string | null {
  const email = normalizeEmail(value);
  if (!email) return "Email is required.";
  if (email.length > 254) return "Enter a valid email address.";
  const at = email.lastIndexOf("@");
  if (at < 1 || at === email.length - 1) return "Enter a valid email address.";
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (local.length > 64 || !LOCAL_PART.test(local)) return "Enter a valid email address.";
  if (domain.length > 253) return "Enter a valid email address.";
  const labels = domain.split(".");
  if (labels.length < 2) return "Enter a valid email address.";
  if (!labels.every((label) => LABEL.test(label))) return "Enter a valid email address.";
  if (!TLD.test(labels[labels.length - 1])) return "Enter a valid email address.";
  return null;
}

export function passwordProblem(value: unknown): string | null {
  const password = String(value ?? "");
  if (password.length < 8) return "Password must contain at least 8 characters.";
  if (password.length > 128) return "Password must be 128 characters or fewer.";
  if (!/[A-Z]/.test(password)) return "Password must include an uppercase letter.";
  if (!/[a-z]/.test(password)) return "Password must include a lowercase letter.";
  if (!/[0-9]/.test(password)) return "Password must include a number.";
  if (!/[^A-Za-z0-9\s]/.test(password)) return "Password must include a symbol.";
  return null;
}

export function maskEmail(email: string) {
  const at = email.lastIndexOf("@");
  if (at < 1) return "your email";
  const local = email.slice(0, at);
  return `${local.slice(0, 1)}${"*".repeat(Math.max(2, Math.min(local.length - 1, 6)))}${email.slice(at)}`;
}
