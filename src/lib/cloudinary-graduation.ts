import { serverEnv } from "@/lib/iscae-server";

type CloudinaryParams = Record<string, string | number | boolean | null | undefined>;

export type GraduationCloudinaryConfig = {
  cloudName: string;
  apiKey: string;
  apiSecret: string;
};

export function graduationCloudinaryConfig(): GraduationCloudinaryConfig | null {
  const cloudName = serverEnv("CLOUDINARY_CLOUD_NAME");
  const apiKey = serverEnv("CLOUDINARY_API_KEY");
  const apiSecret = serverEnv("CLOUDINARY_API_SECRET");
  if (!cloudName || !apiKey || !apiSecret) return null;
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(cloudName) || !/^[A-Za-z0-9]{1,128}$/.test(apiKey))
    return null;
  return { cloudName, apiKey, apiSecret };
}

/** Cloudinary REST API signature (SHA-1, sorted parameters, secret appended). */
export async function signGraduationCloudinaryParams(
  params: CloudinaryParams,
  apiSecret: string,
): Promise<string> {
  const canonical = Object.entries(params)
    .filter(([, value]) => value !== null && value !== undefined && value !== "")
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${String(value)}`.replace(/&/g, "%26"))
    .join("&");
  const digest = await crypto.subtle.digest(
    "SHA-1",
    new TextEncoder().encode(canonical + apiSecret),
  );
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function graduationPhotoDownloadUrl(
  config: GraduationCloudinaryConfig,
  publicId: string,
  format: string,
  expiresAt: number,
): Promise<string> {
  const timestamp = Math.floor(Date.now() / 1000);
  const params = {
    timestamp,
    public_id: publicId,
    format,
    type: "authenticated",
    expires_at: expiresAt,
  };
  const signature = await signGraduationCloudinaryParams(params, config.apiSecret);
  const query = new URLSearchParams({
    ...Object.fromEntries(Object.entries(params).map(([key, value]) => [key, String(value)])),
    signature,
    api_key: config.apiKey,
  });
  return `https://api.cloudinary.com/v1_1/${encodeURIComponent(config.cloudName)}/image/download?${query.toString()}`;
}
