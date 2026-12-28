import type { Prisma } from "@prisma/client";
import { sanitizeExternalUrl } from "./practitionerVisibility";

export const CREATOR_INVITE_DAYS = Math.max(1, Number(process.env.CREATOR_INVITE_DAYS) || 14);
export const CREATOR_BULK_MAX = 50;
export const CREATOR_INVITES_PER_DAY = 100;
export const CREATOR_NOTE_MAX = 1000;
export const CREATOR_BIO_MAX = 300;
export const CREATOR_ABOUT_MAX = 3000;
export const CREATOR_EXPERTISE_MAX = 10;

export const CREATOR_TITLE_MAX = 100;
export const CREATOR_FEATURED_MAX = 12;
export const CREATOR_GALLERY_MAX = 12;
export const CREATOR_ACHIEVEMENTS_MAX = 20;
export const CREATOR_EXTRA_LINKS_MAX = 6;
export const GALLERY_MAX_BYTES = 10 * 1024 * 1024;
export const CREATOR_PHOTO_MAX_BYTES = 5 * 1024 * 1024;
export const CREATOR_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];

export const CREATOR_CATEGORIES = [
  "Travel", "Photography & Filmmaking", "Sailing", "Fitness & Wellness", "Dance", "Music", "Other",
] as const;

export const EXPERIENCE_RANGES = ["Less than 1 year", "1\u20133 years", "3\u20135 years", "5\u201310 years", "10+ years"] as const;

export const experienceOf = (value: unknown): string | null => {
  const wanted = String(value ?? "").trim().replace(/\s*-\s*/g, "\u2013").toLowerCase();
  return EXPERIENCE_RANGES.find((item) => item.toLowerCase() === wanted) ?? null;
};

export const CONTENT_TYPES = ["VIDEO", "ARTICLE", "PODCAST", "PROJECT", "OTHER"] as const;

export const contentTypeOf = (value: unknown): string | null => {
  const wanted = String(value ?? "").trim().toUpperCase();
  return CONTENT_TYPES.find((item) => item === wanted) ?? null;
};

export const phoneOf = (value: unknown): string | null => {
  const raw = String(value ?? "").trim();
  if (!/^\+?[0-9][0-9 ()-]{5,22}$/.test(raw)) return null;
  const digits = raw.replace(/\D/g, "");
  return digits.length >= 7 && digits.length <= 15 ? raw.replace(/\s+/g, " ") : null;
};

export function thumbnailFor(url: string): string | null {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./, "").replace(/^m\./, "");
    let id: string | null = null;
    if (host === "youtu.be") id = parsed.pathname.split("/")[1] || null;
    else if (host === "youtube.com" || host === "music.youtube.com") {
      if (parsed.pathname === "/watch") id = parsed.searchParams.get("v");
      else {
        const match = parsed.pathname.match(/^\/(?:shorts|embed|live)\/([^/?]+)/);
        id = match ? match[1] : null;
      }
    }
    return id && /^[\w-]{6,20}$/.test(id) ? `https://img.youtube.com/vi/${id}/hqdefault.jpg` : null;
  } catch {
    return null;
  }
}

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

export const creatorCardSelect = {
  id: true,
  slug: true,
  creatorCategory: true,
  professionalTitle: true,
  expertise: true,
  shortBio: true,
  location: true,
  profileImageUrl: true,
  creatorPublishedAt: true,
  user: { select: { fullName: true, avatarMode: true, avatarId: true } },
} satisfies Prisma.PractitionerProfileSelect;

export const creatorDetailInclude = {
  creatorFeatured: { orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] },
  creatorGallery: { orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] },
  creatorAchievements: { orderBy: [{ year: "desc" }, { sortOrder: "asc" }] },
} satisfies Prisma.PractitionerProfileInclude;

export const creatorSelect = {
  ...creatorCardSelect,
  about: true,
  languages: true,
  websiteUrl: true,
  instagramUrl: true,
  facebookUrl: true,
  youtubeUrl: true,
  tiktokUrl: true,
  linkedinUrl: true,
  portfolioUrl: true,
  experienceRange: true,
  extraLinks: true,
  creatorFeatured: { orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] },
  creatorGallery: { orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] },
  creatorAchievements: { orderBy: [{ year: "desc" }, { sortOrder: "asc" }] },
} satisfies Prisma.PractitionerProfileSelect;

export const extraLinksOf = (row: any): { label: string; url: string }[] =>
  (Array.isArray(row.extraLinks) ? row.extraLinks : [])
    .map((item: any) => ({ label: String(item?.label ?? "").slice(0, 40), url: sanitizeExternalUrl(item?.url) }))
    .filter((item: any) => item.label && item.url);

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
  title: row.professionalTitle ?? null,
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
  extraLinks: extraLinksOf(row),
  experience: row.experienceRange ?? null,
  featuredContent: (row.creatorFeatured ?? []).map((item: any) => ({ id: item.id, title: item.title, type: item.contentType, url: item.url, description: item.description, thumbnailUrl: item.thumbnailUrl })),
  gallery: (row.creatorGallery ?? []).map((item: any) => ({ id: item.id, url: item.url })),
  achievements: (row.creatorAchievements ?? []).map((item: any) => ({ id: item.id, name: item.name, year: item.year, description: item.description })),
  publishedAt: row.creatorPublishedAt,
});

export function creatorGaps(row: any, user: { fullName?: string | null; avatarMode?: string | null }) {
  const missing: string[] = [];
  if (!user.fullName?.trim()) missing.push("fullName");
  if (!row.creatorPhone?.trim()) missing.push("phone");
  if (!row.location?.trim()) missing.push("location");
  if (!(row.languages?.length > 0)) missing.push("languages");
  if (!row.about?.trim()) missing.push("about");
  if (!row.creatorCategory) missing.push("creatorCategory");
  if (!row.professionalTitle?.trim()) missing.push("title");
  if (!(row.expertise?.length > 0)) missing.push("expertise");
  if (!row.profileImageUrl && user.avatarMode !== "AVATAR") missing.push("profilePicture");
  return missing;
}
