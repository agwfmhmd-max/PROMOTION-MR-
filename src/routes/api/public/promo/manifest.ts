import { createFileRoute } from "@tanstack/react-router";
import { resolvePromoPwa } from "@/lib/promo-pwa";
import { buildPwaName, isCloudinaryLogo, STATIC_PWA_ICONS } from "@/lib/pwa-manifest-helpers";

function noStoreHeaders(contentType: string): HeadersInit {
  return {
    "content-type": contentType,
    "cache-control": "no-store, no-cache, must-revalidate, max-age=0",
    pragma: "no-cache",
    vary: "Host",
  };
}
function jsonError(message: string, status: number): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: noStoreHeaders("application/json; charset=utf-8"),
  });
}
function safePagePath(requestUrl: URL, slug: string): { startUrl: string; scope: string } {
  const raw = requestUrl.searchParams.get("page") ?? "";
  if (raw.startsWith("/promo/")) {
    const path = raw.split(/[?#]/)[0] ?? "";
    const routeValue = path.slice("/promo/".length).replace(/\/$/, "").toLowerCase();
    const routeMatch = /-(\d{1,3})$/.exec(routeValue);
    const routeSlug = /^\d{1,3}$/.test(routeValue)
      ? `iscae-promo-${Number(routeValue)}`
      : routeMatch
        ? `${routeValue.replace(/-\d{1,3}$/, "")}-promo-${Number(routeMatch[1])}`
        : routeValue;
    if (routeSlug === slug) return { startUrl: path, scope: "/promo/" };
  }
  if (raw.startsWith("/site/"))
    return { startUrl: `/site/index.html?promo=${encodeURIComponent(slug)}`, scope: "/site/" };
  return { startUrl: `/site/index.html?promo=${encodeURIComponent(slug)}`, scope: "/" };
}

export const Route = createFileRoute("/api/public/promo/manifest")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const url = new URL(request.url);
          const resolved = await resolvePromoPwa(request);
          if (!resolved) return jsonError("Promotion introuvable.", 404);
          const { promotion, institution } = resolved;
          const slug = String(promotion.slug || `iscae-promo-${promotion.number}`).toLowerCase();
          const { startUrl, scope } = safePagePath(url, slug);
          const short = institution?.short_name || "Promotion";
          const labelFr =
            promotion.name_fr ||
            `${promotion.number}${promotion.number === 1 ? "ère" : "ème"} Promotion`;
          const labelAr = promotion.name_ar || `الدفعة ${promotion.number}`;
          /* اسم قصير (ISCAE — 18ème Promotion) بدل الاسم الكامل الطويل؛ الاسم الكامل في الوصف */
          const name = buildPwaName(short, labelFr, labelAr, Boolean(institution?.name_fr));
          const fullInstitution = institution?.name_fr || institution?.name_ar || short;
          const promotionParam = encodeURIComponent(slug);
          const icon = `/api/public/promo/pwa-icon?promotion=${promotionParam}`;
          /* شعار على Cloudinary: أيقونات PNG مربعة للدفعة نفسها لكل الأجهزة (هاتف وحاسوب) */
          const promoPng = isCloudinaryLogo(promotion.logo_url);
          const pngIcon = (kind: "192" | "512" | "maskable") => `${icon}&fmt=png&size=${kind}`;
          const manifest = {
            id: startUrl,
            name,
            /* الاسم المختصر الظاهر تحت أيقونة التطبيق: ISCAE 18 */
            short_name: `${short} ${promotion.number}`.trim().slice(0, 12),
            description: `${fullInstitution} — ${labelFr} / ${labelAr}`,
            start_url: startUrl,
            scope,
            display: "standalone",
            background_color: "#180a42",
            theme_color: "#180a42",
            icons: promoPng
              ? [
                  { src: pngIcon("192"), sizes: "192x192", type: "image/png", purpose: "any" },
                  { src: pngIcon("512"), sizes: "512x512", type: "image/png", purpose: "any" },
                  {
                    src: pngIcon("maskable"),
                    sizes: "512x512",
                    type: "image/png",
                    purpose: "maskable",
                  },
                ]
              : [
                  /* أيقونات PNG ثابتة (192/512) شرط أساسي لقبول المتصفحات التثبيت */
                  {
                    src: STATIC_PWA_ICONS["192"].src,
                    sizes: "192x192",
                    type: "image/png",
                    purpose: "any",
                  },
                  {
                    src: STATIC_PWA_ICONS["512"].src,
                    sizes: "512x512",
                    type: "image/png",
                    purpose: "any",
                  },
                  {
                    src: STATIC_PWA_ICONS.maskable.src,
                    sizes: "512x512",
                    type: "image/png",
                    purpose: "maskable",
                  },
                  { src: icon, sizes: "any", type: "image/svg+xml", purpose: "any" },
                  {
                    src: `${icon}&maskable=1`,
                    sizes: "any",
                    type: "image/svg+xml",
                    purpose: "maskable",
                  },
                ],
          };
          return new Response(JSON.stringify(manifest), {
            headers: noStoreHeaders("application/manifest+json; charset=utf-8"),
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : "PWA_MANIFEST_ERROR";
          return jsonError(
            message === "PWA_SERVER_KEY_MISSING"
              ? "PWA server configuration is unavailable."
              : "تعذّر تجهيز ملف تثبيت الدفعة.",
            message === "PWA_SERVER_KEY_MISSING" ? 503 : 500,
          );
        }
      },
    },
  },
});
