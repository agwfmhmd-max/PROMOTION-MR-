import { SUPABASE_URL } from "@/lib/iscae-config";
import { serverEnv } from "@/lib/iscae-server";

type PromotionRow = {
  id: string;
  number: number;
  slug: string | null;
  name_ar: string | null;
  name_fr: string | null;
  logo_url: string | null;
  logo_style: string | null;
  institution_id: string | null;
  domain: string | null;
};
type InstitutionRow = {
  short_name: string | null;
  name_ar: string | null;
  name_fr: string | null;
};
export type PromoPwaData = { promotion: PromotionRow; institution: InstitutionRow | null };

const PROMO_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*-promo-[1-9]\d{0,2}$/;
const SHORT_SLUG_RE = /^([a-z0-9]+(?:-[a-z0-9]+)*)-([1-9]\d{0,2})$/;

function serviceKey(): string | null {
  return serverEnv("SUPABASE_SERVICE_ROLE_KEY") ?? serverEnv("SUPABASE_SERVICE_KEY") ?? null;
}
function hostOf(request: Request, url: URL): string {
  const raw = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? url.host;
  const host = raw.split(",")[0]?.trim() ?? url.host;
  try {
    return new URL(`http://${host}`).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return url.hostname.toLowerCase().replace(/\.$/, "");
  }
}
function selectorSlug(value: string): string | null {
  const v = value.trim().toLowerCase();
  if (/^\d{1,3}$/.test(v) && Number(v) >= 1) return `iscae-promo-${Number(v)}`;
  if (PROMO_SLUG_RE.test(v)) return v;
  const short = SHORT_SLUG_RE.exec(v);
  return short ? `${short[1]}-promo-${Number(short[2])}` : null;
}
async function queryRows<T>(path: string, key: string): Promise<T[]> {
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    headers: { apikey: key, Authorization: `Bearer ${key}` },
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`PUBLIC_PROMO_LOOKUP_${response.status}`);
  return (await response.json()) as T[];
}

export async function resolvePromoPwa(request: Request): Promise<PromoPwaData | null> {
  const url = new URL(request.url);
  const key = serviceKey();
  if (!key) throw new Error("PWA_SERVER_KEY_MISSING");
  const selectorValue = url.searchParams.get("promotion") ?? "";
  const slug = selectorSlug(selectorValue);
  if (selectorValue && !slug) return null;

  let rows: PromotionRow[] = [];
  if (slug) {
    rows = await queryRows<PromotionRow>(
      `promotions?select=id,number,slug,name_ar,name_fr,logo_url,logo_style,institution_id,domain&slug=eq.${encodeURIComponent(slug)}&limit=1`,
      key,
    );
    if (!rows[0] && slug === "iscae-promo-18") {
      rows = await queryRows<PromotionRow>(
        "promotions?select=id,number,slug,name_ar,name_fr,logo_url,logo_style,institution_id,domain&number=eq.18&limit=1",
        key,
      );
    }
  } else {
    const host = hostOf(request, url);
    rows = await queryRows<PromotionRow>(
      `promotions?select=id,number,slug,name_ar,name_fr,logo_url,logo_style,institution_id,domain&domain=eq.${encodeURIComponent(host)}&limit=1`,
      key,
    );
    if (
      !rows[0] &&
      /^(?:localhost|127\.0\.0\.1|promo-mr\.vercel\.app|(?:www\.)?promomr\.com|iscae-promo-18(?:-[a-z0-9-]+)?\.vercel\.app)$/i.test(
        host,
      )
    ) {
      rows = await queryRows<PromotionRow>(
        "promotions?select=id,number,slug,name_ar,name_fr,logo_url,logo_style,institution_id,domain&number=eq.18&limit=1",
        key,
      );
    }
  }
  const promotion = rows[0];
  if (!promotion) return null;
  let institution: InstitutionRow | null = null;
  if (promotion.institution_id) {
    const found = await queryRows<InstitutionRow>(
      `institutions?select=short_name,name_ar,name_fr&id=eq.${encodeURIComponent(promotion.institution_id)}&limit=1`,
      key,
    );
    institution = found[0] ?? null;
  }
  return { promotion, institution };
}

export function promoLogoStoragePath(ref: string | null): string | null {
  if (!ref) return null;
  let value = ref.trim();
  if (/^https?:\/\//i.test(value)) {
    try {
      const parsed = new URL(value);
      if (parsed.hostname !== new URL(SUPABASE_URL).hostname) return null;
      const match = parsed.pathname.match(
        /\/storage\/v1\/object\/(?:sign|public)\/student-photos\/(.+)$/,
      );
      if (!match) return null;
      value = decodeURIComponent(match[1]);
    } catch {
      return null;
    }
  }
  value = value.split(/[?#]/)[0];
  if (!/^promotions\/[0-9a-f-]{36}\/[A-Za-z0-9._/-]+$/i.test(value) || value.includes(".."))
    return null;
  return value;
}

export async function fetchPromoLogoBytes(
  path: string,
): Promise<{ bytes: Uint8Array; mime: string } | null> {
  const key = serviceKey();
  if (!key) return null;
  const encodedPath = path.split("/").map(encodeURIComponent).join("/");
  const signResponse = await fetch(
    `${SUPABASE_URL}/storage/v1/object/sign/student-photos/${encodedPath}`,
    {
      method: "POST",
      headers: { apikey: key, Authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ expiresIn: 300 }),
      cache: "no-store",
    },
  ).catch(() => null);
  if (!signResponse?.ok) return null;
  const signed = (await signResponse.json().catch(() => null)) as { signedURL?: string } | null;
  if (!signed?.signedURL) return null;
  let signedUrl: URL;
  try {
    signedUrl = new URL(signed.signedURL, SUPABASE_URL);
  } catch {
    return null;
  }
  if (signedUrl.hostname !== new URL(SUPABASE_URL).hostname) return null;
  if (signedUrl.pathname.startsWith("/object/")) {
    signedUrl.pathname = `/storage/v1${signedUrl.pathname}`;
  }
  if (!signedUrl.pathname.startsWith("/storage/v1/object/sign/")) return null;
  const imageResponse = await fetch(signedUrl, { cache: "no-store" }).catch(() => null);
  if (!imageResponse?.ok) return null;
  const mime = (imageResponse.headers.get("content-type") ?? "").split(";")[0].toLowerCase();
  if (!new Set(["image/png", "image/jpeg", "image/webp"]).has(mime)) return null;
  const bytes = new Uint8Array(await imageResponse.arrayBuffer());
  if (!bytes.length || bytes.length > 4 * 1024 * 1024) return null;
  return { bytes, mime };
}
