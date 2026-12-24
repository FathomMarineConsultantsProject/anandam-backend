import { sanitizeExternalUrl } from "./practitionerVisibility";

export const CREATOR_INVITE_DAYS = Math.max(1, Number(process.env.CREATOR_INVITE_DAYS) || 14);
export const CREATOR_BULK_MAX = 50;
export const CREATOR_INVITES_PER_DAY = 100;
export const CREATOR_NOTE_MAX = 1000;
export const CREATOR_BIO_MAX = 300;
export const CREATOR_ABOUT_MAX = 3000;
export const CREATOR_EXPERTISE_MAX = 10;

export const CREATOR_CATEGORIES = [
  "Fitness", "Yoga", "Fashion", "Nutrition", "Wellness", "Mindfulness", "Travel", "Lifestyle", "Food", "Music", "Photography", "Education", "Other",
] as const;

export const categoryOf = (value: unknown): string | null => {
  const wanted = String(value ?? "").trim().toLowerCase();
  return CREATOR_CATEGORIES.find((item) => item.toLowerCase() === wanted) ?? null;
};

export type InviteTemplate = { key: string; name: string; subject: string; paragraphs: string[] };

export const INVITE_TEMPLATES: InviteTemplate[] = [
  {
    key: "welcome",
    name: "Warm welcome",
    subject: "You're invited to join Anandüm as a creator",
    paragraphs: [
      "Anandüm is a wellbeing platform built for seafarers and the people who support them. We think your content would mean a lot to this community.",
      "We'd love to have you as a creator. Your profile would appear in the Creators section of the Marketplace for every member to explore.",
    ],
  },
  {
    key: "collaboration",
    name: "Collaboration",
    subject: "Create with Anandüm",
    paragraphs: [
      "We follow your work and think there is a good fit with what we are building at Anandüm, a wellbeing platform for seafarers and their families.",
      "We'd like to invite you to join as a creator, share your content with our members and collaborate with us over time.",
    ],
  },
  {
    key: "community",
    name: "Community",
    subject: "Share your content with the Anandüm community",
    paragraphs: [
      "Anandüm brings seafarers, their families and wellbeing practitioners together in one place.",
      "Join as a creator to put your bio, expertise and links in front of that community, and let members find you in the Marketplace.",
    ],
  },
  {
    key: "short",
    name: "Short and direct",
    subject: "Join Anandüm as a creator",
    paragraphs: [
      "We'd like to invite you to join Anandüm as a creator. It takes a few minutes to set up your profile, and it goes live in the Marketplace as soon as you finish.",
    ],
  },
];

export const templateOf = (key: unknown) => INVITE_TEMPLATES.find((item) => item.key === String(key ?? "").trim().toLowerCase());

const FREE_MAIL = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "yahoo.in", "yahoo.co.in", "outlook.com", "hotmail.com", "live.com", "msn.com", "icloud.com", "me.com", "aol.com",
  "proton.me", "protonmail.com", "rediffmail.com", "zoho.com", "gmx.com", "mail.com", "yandex.com",
]);

const titled = (raw: string) =>
  raw
    .replace(/[0-9]+/g, " ")
    .split(/[\s._+-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(" ");

const SECOND_LEVEL = new Set(["co", "com", "org", "net", "ac", "gov", "edu"]);

export function nameFromEmail(email: string): string {
  const [local = "", domain = ""] = email.toLowerCase().split("@");
  if (domain && !FREE_MAIL.has(domain)) {
    const labels = domain.split(".");
    const index = labels.length >= 3 && SECOND_LEVEL.has(labels[labels.length - 2]) ? labels.length - 3 : labels.length - 2;
    const brand = titled(labels[Math.max(0, index)] ?? "");
    if (brand) return brand;
  }
  return titled(local) || "there";
}

export const greetingName = (name: string | null | undefined, email: string) => {
  const entered = (name ?? "").trim();
  return entered ? { name: entered, source: "ENTERED" as const } : { name: nameFromEmail(email), source: "EMAIL" as const };
};

export const inviteBase = () => (process.env.INVITE_LINK_BASE_URL || process.env.FRONTEND_URL || "https://anandam-frontend-nine.vercel.app").replace(/\/$/, "");

export const inviteLink = (token: string) => `${inviteBase()}/signup?ref=${encodeURIComponent(token)}&as=creator`;

export function renderInvite(template: InviteTemplate, name: string, note: string) {
  const greeting = `Hi ${name},`;
  const paragraphs = [...template.paragraphs, ...(note ? [note] : [])];
  return { subject: template.subject, greeting, paragraphs };
}

export const imageOf = (value: unknown): string | null => {
  const url = sanitizeExternalUrl(value);
  return url && url.startsWith("https://") ? url.slice(0, 500) : null;
};

export const defaultInviteImage = () => imageOf(process.env.CREATOR_INVITE_IMAGE_URL);

export const urlField = (value: unknown, label: string): string | null | undefined => {
  if (value === undefined) return undefined;
  if (value === null || String(value).trim() === "") return null;
  const url = sanitizeExternalUrl(value);
  if (!url) throw new Error(`${label} must be a valid web address.`);
  return url.slice(0, 500);
};

export const creatorSelect = {
  id: true,
  slug: true,
  creatorCategory: true,
  expertise: true,
  shortBio: true,
  about: true,
  location: true,
  languages: true,
  profileImageUrl: true,
  websiteUrl: true,
  instagramUrl: true,
  facebookUrl: true,
  youtubeUrl: true,
  tiktokUrl: true,
  linkedinUrl: true,
  portfolioUrl: true,
  creatorPublishedAt: true,
  user: { select: { fullName: true, avatarMode: true, avatarId: true } },
} as const;

const links = (row: any) => ({
  instagram: sanitizeExternalUrl(row.instagramUrl),
  youtube: sanitizeExternalUrl(row.youtubeUrl),
  facebook: sanitizeExternalUrl(row.facebookUrl),
  tiktok: sanitizeExternalUrl(row.tiktokUrl),
  linkedin: sanitizeExternalUrl(row.linkedinUrl),
  website: sanitizeExternalUrl(row.websiteUrl),
  portfolio: sanitizeExternalUrl(row.portfolioUrl),
});

export const toCreatorCard = (row: any) => ({
  id: row.id,
  slug: row.slug,
  name: row.user?.fullName ?? null,
  category: row.creatorCategory,
  shortBio: row.shortBio,
  expertise: row.expertise ?? [],
  location: row.location,
  profileImageUrl: row.profileImageUrl,
  avatarMode: row.user?.avatarMode,
  avatarId: row.user?.avatarId,
});

export const toCreatorProfile = (row: any) => ({
  ...toCreatorCard(row),
  about: row.about,
  languages: row.languages ?? [],
  links: links(row),
  publishedAt: row.creatorPublishedAt,
});

export function creatorGaps(row: any, user: { fullName?: string | null; avatarMode?: string | null }) {
  const missing: string[] = [];
  if (!user.fullName?.trim()) missing.push("fullName");
  if (!row.location?.trim()) missing.push("location");
  if (!row.creatorCategory) missing.push("creatorCategory");
  if (!row.shortBio?.trim()) missing.push("shortBio");
  if (!(row.expertise?.length > 0)) missing.push("expertise");
  if (!Object.values(links(row)).some(Boolean)) missing.push("links");
  if (!row.profileImageUrl && user.avatarMode !== "AVATAR") missing.push("profilePicture");
  return missing;
}
