import { del } from "@vercel/blob";
import type { Tx } from "./platform.service";

export type StoredFile = { kind: "DOCUMENT" | "PROFILE" | "RESORT" | "EXPERIENCE"; pathname: string };

const env = (...names: string[]) => names.map((name) => process.env[name]?.trim()).find(Boolean) || "";

function credentials(kind: StoredFile["kind"]): { storeId: string; token?: string } | null {
  if (kind === "DOCUMENT" || kind === "PROFILE") {
    const storeId = kind === "DOCUMENT" ? env("PRACTITIONER_DOCUMENT_STORE_ID") : env("PRACTITIONER_PROFILE_BLOB_STORE_ID", "BLOB_STORE_ID");
    return storeId ? { storeId } : null;
  }
  const experience = kind === "EXPERIENCE";
  const token = experience
    ? env("EXPERIENCE_BLOB_READ_WRITE_TOKEN", "RESORT_IMAGE_BLOB_READ_WRITE_TOKEN", "BLOB_READ_WRITE_TOKEN")
    : env("RESORT_IMAGE_BLOB_READ_WRITE_TOKEN");
  const storeId = experience ? env("EXPERIENCE_BLOB_STORE_ID", "RESORT_IMAGE_BLOB_STORE_ID") : env("RESORT_IMAGE_BLOB_STORE_ID");
  return token && storeId ? { token, storeId } : null;
}

export async function filesOf(tx: Tx, userId: string) {
  const ofOwner = { property: { owner: { userId } } };
  const [profile, resortImages, eventImages, experiences] = await Promise.all([
    tx.practitionerProfile.findUnique({ where: { userId }, select: { profileImagePathname: true, documents: { select: { blobPathname: true } } } }),
    tx.resortImage.findMany({ where: ofOwner, select: { pathname: true } }),
    tx.resortEventImage.findMany({ where: { event: ofOwner }, select: { pathname: true } }),
    tx.marketplaceExperience.findMany({ where: { authorId: userId }, select: { photos: true, authorPhotoPathname: true } }),
  ]);
  const files: StoredFile[] = [];
  const add = (kind: StoredFile["kind"], pathname: unknown) => {
    if (typeof pathname === "string" && pathname) files.push({ kind, pathname });
  };
  add("PROFILE", profile?.profileImagePathname);
  for (const document of profile?.documents || []) add("DOCUMENT", document.blobPathname);
  for (const image of [...resortImages, ...eventImages]) add("RESORT", image.pathname);
  for (const experience of experiences) {
    add("EXPERIENCE", experience.authorPhotoPathname);
    for (const photo of Array.isArray(experience.photos) ? (experience.photos as { pathname?: string }[]) : []) add("EXPERIENCE", photo?.pathname);
  }
  return files;
}

export async function deleteStoredFiles(files: StoredFile[]) {
  const results = await Promise.allSettled(files.map(async (file) => {
    const access = credentials(file.kind);
    if (!access) throw new Error(`No storage configured for ${file.kind}`);
    await del(file.pathname, access);
  }));
  const failed = files.filter((_, index) => results[index].status === "rejected");
  if (failed.length) console.error("Stored files left behind:", failed.map((file) => file.pathname));
  return { removed: files.length - failed.length, failed: failed.length };
}
