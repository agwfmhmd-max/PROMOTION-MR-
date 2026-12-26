import { createFileRoute } from "@tanstack/react-router";
import { fetchPromoLogoBytes, promoLogoStoragePath, resolvePromoPwa } from "@/lib/promo-pwa";
import {
  cloudinaryPwaIconUrl,
  STATIC_PWA_ICONS,
  type PwaIconKind,
} from "@/lib/pwa-manifest-helpers";

function xml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[ch] ?? ch,
  );
}
function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
function fallbackSvg(number: number, shortName: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#180a42"/><stop offset="1" stop-color="#5b21b6"/></linearGradient></defs><rect width="512" height="512" rx="112" fill="url(#g)"/><circle cx="256" cy="210" r="146" fill="none" stroke="#d8b4fe" stroke-width="10" opacity=".75"/><path d="M139 191 256 137l117 54-117 55z" fill="#fff"/><path d="M177 224v49c45 35 113 35 158 0v-49l-79 36z" fill="#e9d5ff"/><path d="M372 198v82" stroke="#fff" stroke-width="10" stroke-linecap="round"/><circle cx="372" cy="291" r="13" fill="#fbbf24"/><text x="256" y="376" text-anchor="middle" font-family="Arial,sans-serif" font-size="68" font-weight="800" fill="#fff">${number}</text><text x="256" y="424" text-anchor="middle" font-family="Arial,sans-serif" font-size="25" font-weight="700" fill="#e9d5ff">${xml(shortName.slice(0, 18))}</text></svg>`;
}
function withLogoSvg(number: number, shortName: string, bytes: Uint8Array, mime: string): string {
  const data = `data:${mime};base64,${base64(bytes)}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#180a42"/><stop offset="1" stop-color="#5b21b6"/></linearGradient><clipPath id="c"><rect x="36" y="36" width="440" height="440" rx="96"/></clipPath></defs><rect width="512" height="512" rx="112" fill="url(#g)"/><rect x="24" y="24" width="464" height="464" rx="104" fill="none" stroke="#d8b4fe" stroke-width="8" opacity=".8"/><image href="${data}" x="64" y="64" width="384" height="384" preserveAspectRatio="xMidYMid meet" clip-path="url(#c)"/><text x="256" y="466" text-anchor="middle" font-family="Arial,sans-serif" font-size="22" font-weight="700" fill="#fff">${xml(shortName.slice(0, 18))} · ${number}</text></svg>`;
}

export const Route = createFileRoute("/api/public/promo/pwa-icon")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const resolved = await resolvePromoPwa(request);
          if (!resolved)
            return new Response("Promotion introuvable.", {
              status: 404,
              headers: { "cache-control": "no-store" },
            });
          const { promotion, institution } = resolved;
          const short = institution?.short_name || "Promotion";
          /* أيقونة PNG مربعة من شعار الدفعة (للهاتف والحاسوب). عند أي فشل نرجع للأيقونة الثابتة الصالحة. */
          if (new URL(request.url).searchParams.get("fmt") === "png") {
            const rawKind = new URL(request.url).searchParams.get("size");
            const kind: PwaIconKind = rawKind === "192" || rawKind === "maskable" ? rawKind : "512";
            const target = cloudinaryPwaIconUrl(promotion.logo_url, kind);
            if (target) {
              const upstream = await fetch(target, { cache: "no-store" }).catch(() => null);
              const type = (upstream?.headers.get("content-type") ?? "")
                .split(";")[0]
                .toLowerCase();
              if (upstream?.ok && type === "image/png") {
                const bytes = new Uint8Array(await upstream.arrayBuffer());
                if (bytes.length > 0 && bytes.length < 1024 * 1024) {
                  return new Response(bytes, {
                    headers: {
                      "content-type": "image/png",
                      "cache-control": "public, max-age=900",
                      "x-content-type-options": "nosniff",
                      vary: "Host",
                    },
                  });
                }
              }
            }
            return new Response(null, {
              status: 302,
              headers: {
                location: STATIC_PWA_ICONS[kind].src,
                "cache-control": "public, max-age=300",
              },
            });
          }
          const storagePath = promoLogoStoragePath(promotion.logo_url);
          const image = storagePath ? await fetchPromoLogoBytes(storagePath) : null;
          const svg = image
            ? withLogoSvg(Number(promotion.number), short, image.bytes, image.mime)
            : fallbackSvg(Number(promotion.number), short);
          return new Response(svg, {
            headers: {
              "content-type": "image/svg+xml; charset=utf-8",
              "cache-control": "no-store, no-cache, must-revalidate, max-age=0",
              pragma: "no-cache",
              "x-content-type-options": "nosniff",
              vary: "Host",
            },
          });
        } catch {
          return new Response("PWA icon unavailable.", {
            status: 503,
            headers: { "cache-control": "no-store" },
          });
        }
      },
    },
  },
});
