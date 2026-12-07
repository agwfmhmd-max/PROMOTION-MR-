import { createFileRoute } from "@tanstack/react-router";
import { SUPABASE_ANON_KEY, SUPABASE_URL } from "@/lib/iscae-config";
import { authenticateCaller, fetchPromotion, json } from "@/lib/iscae-server";
import {
  graduationCloudinaryConfig,
  graduationPhotoDownloadUrl,
} from "@/lib/cloudinary-graduation";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Body = { promotion_id?: unknown; photo_id?: unknown };
type AssetRow = { public_id: string; format: string; version: number };

export const Route = createFileRoute("/api/public/graduate-photos/asset")({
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
        const photoId = String(body.photo_id ?? "").trim();
        if (!UUID_RE.test(promotionId) || !UUID_RE.test(photoId)) {
          return json({ ok: false, error: "INVALID_REQUEST" }, 400);
        }
        const promotion = await fetchPromotion(promotionId, auth.token);
        if (!promotion || promotion.graduation_photos_enabled !== true) {
          return json({ ok: false, error: "GRADUATION_PHOTOS_DISABLED" }, 403);
        }

        const assetResponse = await fetch(
          `${SUPABASE_URL}/rest/v1/rpc/get_graduation_photo_asset`,
          {
            method: "POST",
            headers: {
              apikey: SUPABASE_ANON_KEY,
              Authorization: `Bearer ${auth.token}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ _promotion_id: promotionId, _photo_id: photoId }),
            cache: "no-store",
          },
        );
        if (!assetResponse.ok) return json({ ok: false, error: "PHOTO_ACCESS_FORBIDDEN" }, 403);
        const rows = (await assetResponse.json()) as AssetRow[];
        const asset = rows?.[0];
        if (
          !asset ||
          !/^(jpg|jpeg|png|webp)$/i.test(asset.format) ||
          !asset.public_id.startsWith(`graduation_photos/${promotionId}/`)
        ) {
          return json({ ok: false, error: "PHOTO_NOT_FOUND" }, 404);
        }

        const cloudinary = graduationCloudinaryConfig();
        if (!cloudinary)
          return json({ ok: false, error: "CLOUDINARY_CONFIGURATION_UNAVAILABLE" }, 503);
        const expiresAt = Math.floor(Date.now() / 1000) + 600;
        const url = await graduationPhotoDownloadUrl(
          cloudinary,
          asset.public_id,
          asset.format,
          expiresAt,
        );
        return new Response(JSON.stringify({ ok: true, url, expires_at: expiresAt }), {
          status: 200,
          headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store, private",
            pragma: "no-cache",
          },
        });
      },
    },
  },
});
