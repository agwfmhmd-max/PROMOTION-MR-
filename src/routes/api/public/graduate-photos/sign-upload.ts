import { createFileRoute } from "@tanstack/react-router";
import { SUPABASE_ANON_KEY, SUPABASE_URL } from "@/lib/iscae-config";
import {
  canUploadGraduationPhotos,
  authenticateCaller,
  fetchPromotion,
  json,
} from "@/lib/iscae-server";
import {
  graduationCloudinaryConfig,
  signGraduationCloudinaryParams,
} from "@/lib/cloudinary-graduation";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Body = { promotion_id?: unknown; batch_id?: unknown; asset_id?: unknown };

export const Route = createFileRoute("/api/public/graduate-photos/sign-upload")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const auth = await authenticateCaller(request);
        if ("error" in auth) return auth.error;

        let body: Body;
        try {
          body = (await request.json()) as Body;
        } catch {
          return json({ ok: false, error: "INVALID_REQUEST" }, 400);
        }
        const promotionId = String(body.promotion_id ?? "").trim();
        const batchId = String(body.batch_id ?? "").trim();
        const assetId = String(body.asset_id ?? "").trim();
        if (!UUID_RE.test(promotionId) || !UUID_RE.test(batchId) || !UUID_RE.test(assetId)) {
          return json({ ok: false, error: "INVALID_REQUEST" }, 400);
        }
        const canUpload = await canUploadGraduationPhotos(auth.token, promotionId);
        if (canUpload === null) {
          return json({ ok: false, error: "UPLOAD_PERMISSION_CHECK_UNAVAILABLE" }, 503);
        }
        if (!canUpload) {
          return json({ ok: false, error: "FORBIDDEN" }, 403);
        }

        const promotion = await fetchPromotion(promotionId, auth.token);
        if (!promotion || promotion.graduation_photos_enabled !== true) {
          return json({ ok: false, error: "GRADUATION_PHOTOS_DISABLED" }, 403);
        }
        const cloudinary = graduationCloudinaryConfig();
        if (!cloudinary)
          return json({ ok: false, error: "CLOUDINARY_CONFIGURATION_UNAVAILABLE" }, 503);
        const reservationResponse = await fetch(
          `${SUPABASE_URL}/rest/v1/rpc/reserve_graduation_photo_upload`,
          {
            method: "POST",
            headers: {
              apikey: SUPABASE_ANON_KEY,
              Authorization: `Bearer ${auth.token}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({
              _promotion_id: promotionId,
              _batch_id: batchId,
              _asset_id: assetId,
            }),
            cache: "no-store",
          },
        );
        const reservation = (await reservationResponse.json().catch(() => null)) as
          { message?: string } | boolean | null;
        if (!reservationResponse.ok || reservation !== true) {
          const message =
            typeof reservation === "object" && reservation ? reservation.message || "" : "";
          const error = message.includes("BATCH_CAPACITY_REACHED")
            ? "BATCH_CAPACITY_REACHED"
            : message.includes("BATCH_NOT_ACTIVE")
              ? "BATCH_NOT_ACTIVE"
              : message.includes("GRADUATION_PHOTOS_DISABLED")
                ? "GRADUATION_PHOTOS_DISABLED"
                : message.includes("UPLOAD_TICKET_FORBIDDEN")
                  ? "UPLOAD_TICKET_FORBIDDEN"
                  : "BATCH_NOT_AVAILABLE";
          return json(
            { ok: false, error },
            error === "BATCH_NOT_AVAILABLE" || error === "UPLOAD_TICKET_FORBIDDEN" ? 403 : 409,
          );
        }

        const publicId = `graduation_photos/${promotionId}/${batchId}/${assetId}`;
        const timestamp = Math.floor(Date.now() / 1000);
        const signedParams = {
          overwrite: "true",
          public_id: publicId,
          timestamp,
          type: "authenticated",
        };
        const signature = await signGraduationCloudinaryParams(signedParams, cloudinary.apiSecret);
        return json({
          ok: true,
          cloud_name: cloudinary.cloudName,
          api_key: cloudinary.apiKey,
          public_id: publicId,
          timestamp,
          type: "authenticated",
          overwrite: true,
          signature,
        });
      },
    },
  },
});
