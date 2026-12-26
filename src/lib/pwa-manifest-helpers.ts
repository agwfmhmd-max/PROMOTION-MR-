// Developer: Mohamed Dah Agove
/**
 * مساعدات بحتة (بلا اعتماديات) لملف تثبيت التطبيق (manifest) وأيقونات الدفعة.
 * فُصلت في ملف مستقل ليسهل اختبارها.
 */
export type PwaIconKind = "192" | "512" | "maskable";

const CLOUDINARY_LOGO_RE =
  /^https:\/\/res\.cloudinary\.com\/([A-Za-z0-9_-]{2,64})\/image\/upload\/(v\d{1,12}\/)?([A-Za-z0-9_\-./]+\.(?:png|jpe?g|webp))$/i;

export const STATIC_PWA_ICONS: Record<PwaIconKind, { src: string; sizes: string }> = {
  "192": { src: "/site/icon-192.png", sizes: "192x192" },
  "512": { src: "/site/icon-512.png", sizes: "512x512" },
  maskable: { src: "/site/icon-maskable-512.png", sizes: "512x512" },
};

/** هل شعار الدفعة صورة Cloudinary عامة يمكن تحويلها إلى PNG مربع؟ */
export function isCloudinaryLogo(logoUrl: string | null | undefined): boolean {
  return cloudinaryPwaIconUrl(logoUrl, "512") !== null;
}

/**
 * رابط أيقونة PNG مربعة (192/512/maskable) مولَّدة من شعار الدفعة عبر تحويلات Cloudinary
 * (توسيط على خلفية سوداء كبقية أيقونات الموقع). يعيد null إذا لم يكن الشعار على Cloudinary.
 */
export function cloudinaryPwaIconUrl(
  logoUrl: string | null | undefined,
  kind: PwaIconKind,
): string | null {
  if (!logoUrl) return null;
  const cleanLogoUrl = String(logoUrl).split(/[?#]/)[0] ?? "";
  const match = CLOUDINARY_LOGO_RE.exec(cleanLogoUrl.trim());
  if (!match) return null;
  const cloud = match[1];
  const version = match[2] ?? "";
  const rest = match[3];
  if (!cloud || !rest) return null;
  if (rest.includes("..") || rest.includes("//")) return null;
  const size = kind === "192" ? 192 : 512;
  /* maskable: الشعار أصغر ليبقى داخل المنطقة الآمنة (دائرة 80%) */
  const inner = Math.round(size * (kind === "maskable" ? 0.56 : 0.74));
  const transform = `c_fit,w_${inner},h_${inner}/c_pad,w_${size},h_${size},b_rgb:000000/f_png`;
  return `https://res.cloudinary.com/${cloud}/image/upload/${transform}/${version}${rest}`;
}

/**
 * اسم التطبيق الكامل (يظهر في نافذة التثبيت على الحاسوب وعنوان النافذة): قصير ومقروء،
 * مثل «ISCAE — 18ème Promotion». الاسم الكامل للمؤسسة يبقى في الوصف.
 */
export function buildPwaName(
  short: string,
  labelFr: string,
  labelAr: string,
  hasFrench: boolean,
): string {
  const base = (short || "Promotion").trim();
  const label = (hasFrench ? labelFr : labelAr).trim();
  const full = label ? `${base} — ${label}` : base;
  return full.length > 40 ? `${full.slice(0, 39).trimEnd()}…` : full;
}
