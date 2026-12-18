/**
 * Developer: Mohamed Dah Agove
 * SEO للمنصة المركزية (Vercel Function):
 *  - /promo/<slug>  : يجلب صفحة التطبيق ويحقن عنواناً ووصفاً وcanonical وبيانات منظّمة خاصة بالدفعة.
 *  - /sitemap.xml   : خريطة موقع ديناميكية بكل الدفعات المعروضة للعموم.
 * عند أي خطأ تُعاد الصفحة الأصلية دون حقن، فلا يتأثر عمل الموقع أبداً.
 */
const APP = "https://iscae-promo-18.vercel.app";
const SITE = "https://www.promomr.com";
const SUPABASE_URL = "https://httwzwtyjucqtjpjsvuh.supabase.co";
const SUPABASE_ANON_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imh0dHd6d3R5anVjcXRqcGpzdnVoIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODUzNTY1OTMsImV4cCI6MjEwMDkzMjU5M30.C7kAem3bfJPXvi_7FsKfippVGFX1f3Em_oLbdUFu3O8";

const esc = (value) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

async function publicPromotions() {
  const response = await fetch(`${SUPABASE_URL}/rest/v1/rpc/get_public_promotions`, {
    method: "POST",
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}`, "content-type": "application/json" },
    body: "{}",
  });
  if (!response.ok) throw new Error("promotions unavailable");
  const rows = await response.json();
  return Array.isArray(rows) ? rows : [];
}

const shortRouteOf = (slug) => String(slug).replace(/-promo-([1-9]\d{0,2})$/, "-$1");

function normalizeSlug(raw) {
  const value = String(raw || "").trim().toLowerCase();
  if (/^\d{1,3}$/.test(value)) return `iscae-promo-${Number(value)}`;
  if (/^[a-z0-9]+(?:-[a-z0-9]+)*-promo-[1-9]\d{0,2}$/.test(value)) return value;
  const short = value.match(/^([a-z0-9]+(?:-[a-z0-9]+)*)-([1-9]\d{0,2})$/);
  return short ? `${short[1]}-promo-${short[2]}` : value;
}

function ordinalFr(n) {
  return n === 1 ? "1ère" : `${n}ème`;
}

function buildHead(promo, slugRoute) {
  const number = Number(promo.batch_number);
  const institutionFr = promo.institution_name_fr || promo.institution_short || "";
  const institutionAr = promo.institution_name_ar || institutionFr;
  const short = promo.institution_short || "";
  const article = /^[AEIOUYÉÈ]/i.test(short) ? "l’" : "";
  const nameFr = promo.name_fr || (short ? `${ordinalFr(number)} promotion de ${article}${short}` : `${ordinalFr(number)} promotion de ${institutionFr}`).trim();
  const nameAr = promo.name_ar || `الدفعة ${number} — ${institutionAr}`.trim();
  const title = `${nameFr} | ${nameAr} — PROMO MR`;
  const description =
    `PROMO MR (Promotion MR) : page officielle de la ${nameFr}${institutionFr ? ` — ${institutionFr}` : ""}, Mauritanie. ` +
    `Recherchez un diplômé, spécialités, événements et soirée de remise des diplômes. ` +
    `${nameAr}${institutionAr ? ` — ${institutionAr}` : ""}: منصة Promo للبحث عن الخريجين ومتابعة فعاليات التخرج في موريتانيا.`;
  const url = `${SITE}/promo/${slugRoute}`;
  const keywords = [
    "Promo", "Promotion", "Promotion MR", "PROMO MR", nameFr, nameAr, `${ordinalFr(number)} promotion de ${short}`.trim(), `${ordinalFr(number)} promotion ${short}`.trim(), `Promo ${number}`, `${short} ${number}`.trim(),
    institutionFr, institutionAr, "promotion Mauritanie", "diplômés Mauritanie", "خريجي موريتانيا", "دفعة", "حفل التخرج",
  ].filter(Boolean).join(", ");
  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebPage",
        "@id": `${url}#webpage`,
        url,
        name: title,
        description,
        inLanguage: ["ar", "fr"],
        isPartOf: { "@type": "WebSite", name: "PROMO MR", url: `${SITE}/` },
      },
      {
        "@type": "EducationalOrganization",
        "@id": `${url}#promotion`,
        name: nameFr,
        alternateName: [nameAr, `Promo ${number}`, `${short} ${number}`.trim()].filter(Boolean),
        url,
        parentOrganization: institutionFr || institutionAr ? { "@type": "EducationalOrganization", name: institutionFr || institutionAr, alternateName: institutionAr || undefined } : undefined,
        areaServed: { "@type": "Country", name: "Mauritania" },
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "PROMO MR", item: `${SITE}/` },
          { "@type": "ListItem", position: 2, name: nameFr, item: url },
        ],
      },
    ],
  };
  return { title, description, url, keywords, jsonLd };
}

function inject(html, head, indexable) {
  let out = html;
  const setTag = (pattern, tag) => {
    if (pattern.test(out)) out = out.replace(pattern, tag);
    else out = out.replace("</head>", `${tag}\n</head>`);
  };
  setTag(/<title>[\s\S]*?<\/title>/i, `<title>${esc(head.title)}</title>`);
  setTag(/<meta\s+name="description"[^>]*>/i, `<meta name="description" content="${esc(head.description)}" />`);
  setTag(/<meta\s+property="og:title"[^>]*>/i, `<meta property="og:title" content="${esc(head.title)}" />`);
  setTag(/<meta\s+property="og:description"[^>]*>/i, `<meta property="og:description" content="${esc(head.description)}" />`);
  setTag(/<meta\s+name="twitter:title"[^>]*>/i, `<meta name="twitter:title" content="${esc(head.title)}" />`);
  const extra = [
    `<link rel="canonical" href="${esc(head.url)}" />`,
    `<meta property="og:url" content="${esc(head.url)}" />`,
    `<meta name="keywords" content="${esc(head.keywords)}" />`,
    indexable
      ? `<meta name="robots" content="index,follow,max-image-preview:large" />`
      : `<meta name="robots" content="noindex,nofollow" />`,
    indexable ? `<script type="application/ld+json">${JSON.stringify(head.jsonLd).replace(/</g, "\\u003c")}</script>` : "",
  ].filter(Boolean).join("\n");
  return out.replace("</head>", `${extra}\n</head>`);
}

async function promoPage(req, res) {
  const rawSlug = String((req.query && req.query.slug) || "");
  const slug = normalizeSlug(rawSlug.split("/")[0]);
  const upstream = await fetch(`${APP}/site/index.html?promo=${encodeURIComponent(rawSlug.split("/")[0])}`, { headers: { accept: "text/html" } });
  if (!upstream.ok) {
    res.statusCode = 502;
    res.setHeader("content-type", "text/plain; charset=utf-8");
    return res.end("Bad gateway");
  }
  let html = await upstream.text();
  let indexable = false;
  try {
    const promo = (await publicPromotions()).find((row) => String(row.promo_slug).toLowerCase() === slug);
    if (promo) {
      html = inject(html, buildHead(promo, shortRouteOf(promo.promo_slug)), true);
      indexable = true;
    }
  } catch (_) {
    /* نُبقي الصفحة الأصلية كما هي */
  }
  if (!indexable) html = html.replace("</head>", `<meta name="robots" content="noindex,nofollow" />\n</head>`);
  res.statusCode = 200;
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.setHeader("cache-control", "public, s-maxage=300, stale-while-revalidate=3600");
  return res.end(html);
}

async function sitemap(_req, res) {
  let rows = [];
  try {
    rows = await publicPromotions();
  } catch (_) {}
  const urls = [
    { loc: `${SITE}/`, priority: "1.0" },
    ...rows.map((row) => ({ loc: `${SITE}/promo/${shortRouteOf(row.promo_slug)}`, priority: "0.8" })),
  ];
  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    urls.map((u) => `  <url><loc>${esc(u.loc)}</loc><changefreq>weekly</changefreq><priority>${u.priority}</priority></url>`).join("\n") +
    `\n</urlset>\n`;
  res.statusCode = 200;
  res.setHeader("content-type", "application/xml; charset=utf-8");
  res.setHeader("cache-control", "public, s-maxage=900, stale-while-revalidate=86400");
  return res.end(xml);
}

async function handler(req, res) {
  try {
    if (String(req.query && req.query.kind) === "sitemap") return await sitemap(req, res);
    return await promoPage(req, res);
  } catch (error) {
    res.statusCode = 502;
    res.setHeader("content-type", "text/plain; charset=utf-8");
    return res.end("Bad gateway");
  }
}

/* CommonJS صريح: يعمل على Vercel بغض النظر عن إعداد "type" في أي package.json. */
module.exports = handler;
module.exports.default = handler;
