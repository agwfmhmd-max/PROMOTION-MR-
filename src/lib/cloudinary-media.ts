import {
  graduationCloudinaryConfig,
  signGraduationCloudinaryParams,
} from "@/lib/cloudinary-graduation";

export type MediaResourceType = "image" | "raw";
export type MediaDeliveryType = "authenticated" | "upload";
export type CloudinaryMediaReference = {
  deliveryType: MediaDeliveryType;
  resourceType: MediaResourceType;
  publicId: string;
  format: string;
};

const MEDIA_REFERENCE_RE =
  /^cloudinary:(authenticated|upload):(image|raw):([A-Za-z0-9_/-]+)\.(jpg|jpeg|png|webp|pdf)$/i;
const PUBLIC_ID_RE = /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/;

export function parseCloudinaryMediaReference(value: unknown): CloudinaryMediaReference | null {
  if (typeof value !== "string") return null;
  const match = MEDIA_REFERENCE_RE.exec(value.trim());
  if (!match) return null;
  const [, deliveryType, resourceType, publicId, format] = match;
  if (!deliveryType || !resourceType || !publicId || !format || !PUBLIC_ID_RE.test(publicId))
    return null;
  return {
    deliveryType: deliveryType.toLowerCase() as MediaDeliveryType,
    resourceType: resourceType.toLowerCase() as MediaResourceType,
    publicId,
    format: format.toLowerCase(),
  };
}

export function makeCloudinaryMediaReference(
  deliveryType: MediaDeliveryType,
  resourceType: MediaResourceType,
  publicId: string,
  format: string,
): string {
  if (!PUBLIC_ID_RE.test(publicId) || !/^(jpg|jpeg|png|webp|pdf)$/i.test(format)) {
    throw new Error("INVALID_CLOUDINARY_MEDIA_REFERENCE");
  }
  return `cloudinary:${deliveryType}:${resourceType}:${publicId}.${format.toLowerCase()}`;
}

export function cloudinaryMediaFormatForMime(mimeType: string): string | null {
  const formats: Record<string, string> = {
    "image/jpeg": "jpg",
    "image/jpg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "application/pdf": "pdf",
  };
  return formats[mimeType.toLowerCase()] ?? null;
}

export function cloudinaryMediaPublicUrl(
  cloudName: string,
  resourceType: MediaResourceType,
  publicId: string,
  format: string,
): string {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(cloudName) || !PUBLIC_ID_RE.test(publicId)) {
    throw new Error("INVALID_CLOUDINARY_PUBLIC_URL");
  }
  return `https://res.cloudinary.com/${encodeURIComponent(cloudName)}/${resourceType}/upload/${publicId}.${format.toLowerCase()}`;
}

export async function cloudinaryMediaDownloadUrl(
  reference: CloudinaryMediaReference,
  expiresAt: number,
): Promise<string> {
  const config = graduationCloudinaryConfig();
  if (!config) throw new Error("CLOUDINARY_CONFIGURATION_UNAVAILABLE");
  const timestamp = Math.floor(Date.now() / 1000);
  const params = {
    timestamp,
    public_id: reference.publicId,
    format: reference.format,
    type: "authenticated",
    expires_at: expiresAt,
  };
  const signature = await signGraduationCloudinaryParams(params, config.apiSecret);
  const query = new URLSearchParams({
    ...Object.fromEntries(Object.entries(params).map(([key, value]) => [key, String(value)])),
    signature,
    api_key: config.apiKey,
  });
  return `https://api.cloudinary.com/v1_1/${encodeURIComponent(config.cloudName)}/${reference.resourceType}/download?${query.toString()}`;
}

export async function cloudinaryMediaCleanupToken(
  publicId: string,
  resourceType: MediaResourceType,
  deliveryType: MediaDeliveryType,
  ownerId: string,
  expiresAt: number,
): Promise<string> {
  const config = graduationCloudinaryConfig();
  if (!config || !PUBLIC_ID_RE.test(publicId) || !/^[0-9a-f-]{36}$/i.test(ownerId))
    throw new Error("CLOUDINARY_CONFIGURATION_UNAVAILABLE");
  const message = `${publicId}|${resourceType}|${deliveryType}|${ownerId}|${expiresAt}`;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(config.apiSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  const encoded = btoa(String.fromCharCode(...new Uint8Array(signature)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
  return `${expiresAt}.${encoded}`;
}

export async function verifyCloudinaryMediaCleanupToken(
  token: unknown,
  publicId: string,
  resourceType: MediaResourceType,
  deliveryType: MediaDeliveryType,
  ownerId: string,
): Promise<boolean> {
  const config = graduationCloudinaryConfig();
  if (
    !config ||
    typeof token !== "string" ||
    !PUBLIC_ID_RE.test(publicId) ||
    !/^[0-9a-f-]{36}$/i.test(ownerId)
  )
    return false;
  const match = /^(\d{10})\.([A-Za-z0-9_-]{40,50})$/.exec(token);
  if (!match) return false;
  const expiresAt = Number(match[1]);
  if (
    !Number.isSafeInteger(expiresAt) ||
    expiresAt < Math.floor(Date.now() / 1000) ||
    expiresAt > Math.floor(Date.now() / 1000) + 20 * 60
  )
    return false;
  const expected = await cloudinaryMediaCleanupToken(
    publicId,
    resourceType,
    deliveryType,
    ownerId,
    expiresAt,
  );
  const expectedSignature = expected.split(".")[1] ?? "";
  if (expectedSignature.length !== match[2]?.length) return false;
  let difference = 0;
  for (let index = 0; index < expectedSignature.length; index += 1) {
    difference |= expectedSignature.charCodeAt(index) ^ (match[2]?.charCodeAt(index) ?? 0);
  }
  return difference === 0;
}

export async function destroyCloudinaryMedia(
  reference: CloudinaryMediaReference,
): Promise<boolean> {
  const config = graduationCloudinaryConfig();
  if (!config) throw new Error("CLOUDINARY_CONFIGURATION_UNAVAILABLE");
  const timestamp = Math.floor(Date.now() / 1000);
  const params = { public_id: reference.publicId, timestamp, type: reference.deliveryType };
  const signature = await signGraduationCloudinaryParams(params, config.apiSecret);
  const form = new URLSearchParams({
    ...Object.fromEntries(Object.entries(params).map(([key, value]) => [key, String(value)])),
    signature,
    api_key: config.apiKey,
  });
  const response = await fetch(
    `https://api.cloudinary.com/v1_1/${encodeURIComponent(config.cloudName)}/${reference.resourceType}/destroy`,
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: form,
      cache: "no-store",
    },
  );
  if (!response.ok) return false;
  const result = (await response.json().catch(() => null)) as { result?: string } | null;
  return result?.result === "ok" || result?.result === "not found";
}
