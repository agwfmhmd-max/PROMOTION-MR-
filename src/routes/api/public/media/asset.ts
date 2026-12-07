import { createFileRoute } from "@tanstack/react-router";
import { authenticateCaller, json } from "@/lib/iscae-server";
import { cloudinaryMediaDownloadUrl, parseCloudinaryMediaReference } from "@/lib/cloudinary-media";
import { mediaSelect } from "@/lib/cloudinary-media-auth";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Body = { reference?: unknown; promotion_id?: unknown };

async function canReadReference(
  token: string,
  reference: string,
  promotionId: string,
): Promise<boolean | null> {
  const parsed = parseCloudinaryMediaReference(reference);
  if (!parsed || parsed.deliveryType !== "authenticated") return false;
  const id = parsed.publicId;
  const [root, category, scopedPromotion] = id.split("/");
  if (root !== "private_assets" || scopedPromotion !== promotionId) return false;
  let table: string;
  let field: string;
  if (category === "payment-proofs") {
    table = "subscription_requests";
    field = "proof_path";
  } else if (category === "memories") {
    table = "graduate_memories";
    field = "storage_path";
  } else if (category === "financial-reports") {
    table = "financial_report_entries";
    field = "invoice_path";
  } else if (category === "student-photos") {
    table = "students";
    field = "photo_url";
  } else return false;
  const rows = await mediaSelect<{ id: string }>(token, table, {
    select: "id",
    [field]: `eq.${reference}`,
    promotion_id: `eq.${promotionId}`,
    limit: "1",
  });
  if (!rows) return null;
  return rows.length === 1;
}

export const Route = createFileRoute("/api/public/media/asset")({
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
        const reference = String(body.reference ?? "").trim();
        const promotionId = String(body.promotion_id ?? "").trim();
        if (!UUID_RE.test(promotionId) || !parseCloudinaryMediaReference(reference))
          return json({ ok: false, error: "INVALID_REQUEST" }, 400);
        const allowed = await canReadReference(auth.token, reference, promotionId);
        if (allowed === null)
          return json({ ok: false, error: "PERMISSION_CHECK_UNAVAILABLE" }, 503);
        if (!allowed) return json({ ok: false, error: "MEDIA_ACCESS_FORBIDDEN" }, 403);

        const parsed = parseCloudinaryMediaReference(reference);
        if (!parsed || parsed.deliveryType !== "authenticated")
          return json({ ok: false, error: "MEDIA_NOT_FOUND" }, 404);
        const expiresAt = Math.floor(Date.now() / 1000) + 90;
        let upstream: Response;
        try {
          const downloadUrl = await cloudinaryMediaDownloadUrl(parsed, expiresAt);
          upstream = await fetch(downloadUrl, { cache: "no-store", redirect: "follow" });
        } catch {
          return json({ ok: false, error: "CLOUDINARY_UNAVAILABLE" }, 502);
        }
        if (!upstream.ok || !upstream.body)
          return json({ ok: false, error: "MEDIA_NOT_FOUND" }, 404);
        const contentType =
          parsed.resourceType === "raw"
            ? "application/pdf"
            : `image/${parsed.format === "jpg" ? "jpeg" : parsed.format}`;
        return new Response(upstream.body, {
          status: 200,
          headers: {
            "content-type": contentType,
            "content-disposition":
              parsed.resourceType === "raw" ? "inline; filename=payment-proof.pdf" : "inline",
            "cache-control": "no-store, private, max-age=0",
            pragma: "no-cache",
            "x-content-type-options": "nosniff",
            "referrer-policy": "no-referrer",
          },
        });
      },
    },
  },
});
