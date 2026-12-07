import { createFileRoute } from "@tanstack/react-router";
import { authenticateCaller, json } from "@/lib/iscae-server";
import {
  canManageMediaRole,
  hasGraduateAccount,
  isMediaPlatformAdmin,
  mediaSelect,
} from "@/lib/cloudinary-media-auth";
import {
  cloudinaryMediaCleanupToken,
  cloudinaryMediaFormatForMime,
  cloudinaryMediaPublicUrl,
  makeCloudinaryMediaReference,
  type MediaDeliveryType,
  type MediaResourceType,
} from "@/lib/cloudinary-media";
import {
  graduationCloudinaryConfig,
  signGraduationCloudinaryParams,
} from "@/lib/cloudinary-graduation";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LIMITS: Record<string, { bytes: number; mime: string[]; public: boolean }> = {
  payment_proof: {
    bytes: 12 * 1024 * 1024,
    mime: ["image/jpeg", "image/jpg", "image/png", "image/webp", "application/pdf"],
    public: false,
  },
  memory: {
    bytes: 8 * 1024 * 1024,
    mime: ["image/jpeg", "image/jpg", "image/png", "image/webp"],
    public: false,
  },
  financial_invoice: {
    bytes: 8 * 1024 * 1024,
    mime: ["image/jpeg", "image/jpg", "image/png", "image/webp"],
    public: false,
  },
  student_photo: {
    bytes: 5 * 1024 * 1024,
    mime: ["image/jpeg", "image/jpg", "image/png", "image/webp"],
    public: false,
  },
  promotion_logo: {
    bytes: 5 * 1024 * 1024,
    mime: ["image/jpeg", "image/jpg", "image/png", "image/webp"],
    public: true,
  },
  institution_logo: {
    bytes: 5 * 1024 * 1024,
    mime: ["image/jpeg", "image/jpg", "image/png", "image/webp"],
    public: true,
  },
  testimonial: {
    bytes: 5 * 1024 * 1024,
    mime: ["image/jpeg", "image/jpg", "image/png", "image/webp"],
    public: true,
  },
};

type ReportRow = { id: string; status: string; promotion_id: string };

function detectedMime(bytes: Uint8Array): string | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return "image/jpeg";
  if (bytes.length >= 8 && bytes[0] === 0x89 && String.fromCharCode(...bytes.slice(1, 4)) === "PNG")
    return "image/png";
  if (
    bytes.length >= 12 &&
    String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.slice(8, 12)) === "WEBP"
  )
    return "image/webp";
  if (bytes.length >= 5 && String.fromCharCode(...bytes.slice(0, 5)) === "%PDF-")
    return "application/pdf";
  return null;
}

async function allowedToUpload(
  category: string,
  promotionId: string | null,
  entityId: string | null,
  institutionId: string | null,
  userId: string,
  token: string,
): Promise<{ folder: string; error?: string }> {
  const platform = await isMediaPlatformAdmin(token);
  if (["institution_logo", "testimonial"].includes(category) && !platform)
    return { folder: "", error: "FORBIDDEN" };

  if (category === "testimonial")
    return { folder: `public_assets/testimonials/${crypto.randomUUID()}` };
  if (category === "institution_logo") {
    if (!institutionId || !UUID_RE.test(institutionId))
      return { folder: "", error: "INVALID_REQUEST" };
    const rows = await mediaSelect<{ id: string }>(token, "institutions", {
      select: "id",
      id: `eq.${institutionId}`,
      limit: "1",
    });
    if (!rows?.length) return { folder: "", error: "INSTITUTION_NOT_FOUND" };
    return { folder: `public_assets/institution-logos/${institutionId}/${crypto.randomUUID()}` };
  }

  if (!promotionId || !UUID_RE.test(promotionId)) return { folder: "", error: "INVALID_REQUEST" };
  if (["payment_proof", "memory"].includes(category)) {
    const accountId = await hasGraduateAccount(token, userId, promotionId);
    if (!accountId) return { folder: "", error: "GRADUATE_ACCOUNT_NOT_FOUND" };
    if (category === "memory") {
      const memories = await mediaSelect<{ id: string }>(token, "graduate_memories", {
        select: "id",
        promotion_id: `eq.${promotionId}`,
        account_id: `eq.${accountId}`,
        limit: "3",
      });
      if (!memories) return { folder: "", error: "PERMISSION_CHECK_UNAVAILABLE" };
      if (memories.length >= 3) return { folder: "", error: "MEMORY_LIMIT_REACHED" };
    }
    return {
      folder: `private_assets/${category === "memory" ? "memories" : "payment-proofs"}/${promotionId}/${accountId}/${crypto.randomUUID()}`,
    };
  }

  if (category === "financial_invoice") {
    if (!entityId || !UUID_RE.test(entityId)) return { folder: "", error: "INVALID_REQUEST" };
    const canManage = await canManageMediaRole(token, promotionId, ["finance", "super_admin"]);
    if (!canManage) return { folder: "", error: "FORBIDDEN" };
    const reports = await mediaSelect<ReportRow>(token, "promotion_financial_reports", {
      select: "id,status,promotion_id",
      id: `eq.${entityId}`,
      promotion_id: `eq.${promotionId}`,
      status: "eq.draft",
      limit: "1",
    });
    if (!reports?.length) return { folder: "", error: "REPORT_NOT_DRAFT" };
    return {
      folder: `private_assets/financial-reports/${promotionId}/${entityId}/${crypto.randomUUID()}`,
    };
  }

  if (category === "student_photo") {
    if (!platform) return { folder: "", error: "FORBIDDEN" };
    return { folder: `private_assets/student-photos/${promotionId}/${crypto.randomUUID()}` };
  }

  if (category === "promotion_logo") {
    const canManage = await canManageMediaRole(token, promotionId, ["super_admin", "dept_admin"]);
    if (!canManage) return { folder: "", error: "FORBIDDEN" };
    return { folder: `public_assets/promotion-logos/${promotionId}/${crypto.randomUUID()}` };
  }
  return { folder: "", error: "INVALID_CATEGORY" };
}

function uploadError(status: number, error: string): Response {
  return json({ ok: false, error }, status);
}

export const Route = createFileRoute("/api/public/media/upload")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const auth = await authenticateCaller(request);
        if ("error" in auth) return auth.error;

        const contentLength = Number(request.headers.get("content-length"));
        if (Number.isFinite(contentLength) && contentLength > 13 * 1024 * 1024)
          return uploadError(413, "REQUEST_TOO_LARGE");
        let form: FormData;
        try {
          form = await request.formData();
        } catch {
          return uploadError(400, "INVALID_REQUEST");
        }
        const file = form.get("file");
        if (!(file instanceof File) || file.size < 1) return uploadError(400, "FILE_REQUIRED");
        const category = String(form.get("category") ?? "").trim();
        const rules = LIMITS[category];
        if (!rules) return uploadError(400, "INVALID_CATEGORY");
        if (file.size > rules.bytes) return uploadError(413, "FILE_TOO_LARGE");
        const declaredMime =
          file.type.toLowerCase() === "image/jpg" ? "image/jpeg" : file.type.toLowerCase();
        if (!rules.mime.includes(file.type.toLowerCase()) && !rules.mime.includes(declaredMime))
          return uploadError(415, "UNSUPPORTED_MEDIA_TYPE");
        const bytes = new Uint8Array(await file.arrayBuffer());
        const actualMime = detectedMime(bytes);
        if (!actualMime || actualMime !== declaredMime)
          return uploadError(415, "FILE_CONTENT_MISMATCH");
        const format = cloudinaryMediaFormatForMime(actualMime);
        if (!format) return uploadError(415, "UNSUPPORTED_MEDIA_TYPE");

        const promotionId = String(form.get("promotion_id") ?? "").trim() || null;
        const entityId = String(form.get("entity_id") ?? "").trim() || null;
        const institutionId = String(form.get("institution_id") ?? "").trim() || null;
        const access = await allowedToUpload(
          category,
          promotionId,
          entityId,
          institutionId,
          auth.caller.userId,
          auth.token,
        );
        if (access.error)
          return uploadError(
            access.error === "PERMISSION_CHECK_UNAVAILABLE" ? 503 : 403,
            access.error,
          );

        const cloudinary = graduationCloudinaryConfig();
        if (!cloudinary) return uploadError(503, "CLOUDINARY_CONFIGURATION_UNAVAILABLE");
        const resourceType: MediaResourceType = actualMime === "application/pdf" ? "raw" : "image";
        const deliveryType: MediaDeliveryType = rules.public ? "upload" : "authenticated";
        const params = {
          timestamp: Math.floor(Date.now() / 1000),
          public_id: access.folder,
          type: deliveryType,
          overwrite: "false",
          allowed_formats: format,
        };
        const signature = await signGraduationCloudinaryParams(params, cloudinary.apiSecret);
        const cloudinaryForm = new FormData();
        cloudinaryForm.append(
          "file",
          new Blob([bytes], { type: actualMime }),
          file.name.slice(0, 120) || `upload.${format}`,
        );
        for (const [key, value] of Object.entries(params))
          cloudinaryForm.append(key, String(value));
        cloudinaryForm.append("api_key", cloudinary.apiKey);
        cloudinaryForm.append("signature", signature);
        let cloudinaryResponse: Response;
        try {
          cloudinaryResponse = await fetch(
            `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudinary.cloudName)}/${resourceType}/upload`,
            {
              method: "POST",
              body: cloudinaryForm,
              cache: "no-store",
            },
          );
        } catch {
          return uploadError(502, "CLOUDINARY_UNAVAILABLE");
        }
        const uploaded = (await cloudinaryResponse.json().catch(() => null)) as {
          public_id?: string;
          format?: string;
          resource_type?: string;
          type?: string;
          secure_url?: string;
        } | null;
        if (
          !cloudinaryResponse.ok ||
          !uploaded?.public_id ||
          uploaded.public_id !== access.folder ||
          uploaded.resource_type !== resourceType ||
          uploaded.type !== deliveryType ||
          uploaded.format?.toLowerCase() !== format
        ) {
          return uploadError(502, "CLOUDINARY_UPLOAD_FAILED");
        }
        const reference = rules.public
          ? cloudinaryMediaPublicUrl(cloudinary.cloudName, resourceType, uploaded.public_id, format)
          : makeCloudinaryMediaReference(deliveryType, resourceType, uploaded.public_id, format);
        const expiresAt = Math.floor(Date.now() / 1000) + 15 * 60;
        const cleanupToken = await cloudinaryMediaCleanupToken(
          uploaded.public_id,
          resourceType,
          deliveryType,
          auth.caller.userId,
          expiresAt,
        );
        return new Response(
          JSON.stringify({
            ok: true,
            reference,
            public_id: uploaded.public_id,
            resource_type: resourceType,
            delivery_type: deliveryType,
            cleanup_token: cleanupToken,
          }),
          {
            status: 200,
            headers: {
              "content-type": "application/json; charset=utf-8",
              "cache-control": "no-store, private",
            },
          },
        );
      },
    },
  },
});
