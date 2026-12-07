import { createFileRoute } from "@tanstack/react-router";
import { authenticateCaller, json } from "@/lib/iscae-server";
import {
  destroyCloudinaryMedia,
  makeCloudinaryMediaReference,
  parseCloudinaryMediaReference,
  verifyCloudinaryMediaCleanupToken,
  type MediaDeliveryType,
  type MediaResourceType,
} from "@/lib/cloudinary-media";
import { graduationCloudinaryConfig } from "@/lib/cloudinary-graduation";

type Body = {
  reference?: unknown;
  public_id?: unknown;
  resource_type?: unknown;
  delivery_type?: unknown;
  cleanup_token?: unknown;
};
const PUBLIC_ID_RE = /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/;

export const Route = createFileRoute("/api/public/media/cleanup")({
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
        const publicId = String(body.public_id ?? "").trim();
        const resourceType = String(body.resource_type ?? "").trim() as MediaResourceType;
        const deliveryType = String(body.delivery_type ?? "").trim() as MediaDeliveryType;
        if (
          !PUBLIC_ID_RE.test(publicId) ||
          !["image", "raw"].includes(resourceType) ||
          !["authenticated", "upload"].includes(deliveryType)
        ) {
          return json({ ok: false, error: "INVALID_REQUEST" }, 400);
        }
        const privateRef = parseCloudinaryMediaReference(reference);
        if (deliveryType === "authenticated") {
          if (
            !privateRef ||
            privateRef.publicId !== publicId ||
            privateRef.resourceType !== resourceType ||
            privateRef.deliveryType !== deliveryType
          ) {
            return json({ ok: false, error: "INVALID_REQUEST" }, 400);
          }
        } else {
          const config = graduationCloudinaryConfig();
          if (
            !config ||
            !reference.startsWith(
              `https://res.cloudinary.com/${config.cloudName}/${resourceType}/upload/`,
            ) ||
            !publicId.startsWith("public_assets/")
          )
            return json({ ok: false, error: "INVALID_REQUEST" }, 400);
          const suffix = reference.split("/upload/")[1]?.replace(/^v\d+\//, "");
          if (!suffix || !suffix.startsWith(`${publicId}.`))
            return json({ ok: false, error: "INVALID_REQUEST" }, 400);
        }
        if (
          !(await verifyCloudinaryMediaCleanupToken(
            body.cleanup_token,
            publicId,
            resourceType,
            deliveryType,
            auth.caller.userId,
          ))
        ) {
          return json({ ok: false, error: "CLEANUP_CAPABILITY_INVALID" }, 403);
        }
        try {
          const deleted = await destroyCloudinaryMedia({
            deliveryType,
            resourceType,
            publicId,
            format: "jpg",
          });
          return new Response(JSON.stringify({ ok: true, deleted }), {
            status: 200,
            headers: {
              "content-type": "application/json; charset=utf-8",
              "cache-control": "no-store, private",
            },
          });
        } catch {
          return json({ ok: false, error: "CLOUDINARY_CLEANUP_FAILED" }, 502);
        }
      },
    },
  },
});
