import { del, head, issueSignedToken, presignUrl } from "@vercel/blob";

export const creatorStoreId = () => process.env.PRACTITIONER_PROFILE_BLOB_STORE_ID || process.env.BLOB_STORE_ID;

export async function signCreatorUpload(storeId: string, pathname: string, contentType: string, maxBytes: number) {
  const validUntil = Date.now() + 15 * 60 * 1000;
  const token = await issueSignedToken({ storeId, pathname, operations: ["put"], validUntil, allowedContentTypes: [contentType], maximumSizeInBytes: maxBytes });
  const { presignedUrl } = await presignUrl(token, {
    access: "public", operation: "put", pathname, validUntil, allowedContentTypes: [contentType], maximumSizeInBytes: maxBytes, allowOverwrite: false,
  });
  return { uploadUrl: presignedUrl, expiresAt: new Date(validUntil).toISOString() };
}

export const inspectCreatorBlob = (storeId: string, pathname: string) => head(pathname, { storeId });

export const removeCreatorBlob = (storeId: string, pathname: string) => del(pathname, { storeId });
