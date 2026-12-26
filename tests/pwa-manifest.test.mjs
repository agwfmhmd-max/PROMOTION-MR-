// Developer: Mohamed Dah Agove
import test from "node:test";
import assert from "node:assert/strict";
import {
  buildPwaName,
  cloudinaryPwaIconUrl,
  isCloudinaryLogo,
  STATIC_PWA_ICONS,
} from "../src/lib/pwa-manifest-helpers.ts";

const LOGO =
  "https://res.cloudinary.com/lnox8zzd/image/upload/public_assets/promotion-logos/f07461b7-91e5-47db-aa07-37cffddbd36b/cdfcdfb5-f396-4c26-be35-4d75d353a106.png";

test("الاسم قصير ومقروء (لا اسم المؤسسة الكامل الطويل)", () => {
  const name = buildPwaName("ISCAE", "18ème Promotion", "الدفعة 18", true);
  assert.equal(name, "ISCAE — 18ème Promotion");
  assert.ok(name.length <= 40);
});
test("اسم طويل جداً يُقتطع بعلامة …", () => {
  const name = buildPwaName("A".repeat(30), "Promotion très très longue", "x", true);
  assert.ok(name.length <= 40 && name.endsWith("…"));
});
test("بلا اسم فرنسي يُستعمل الاسم العربي", () => {
  assert.equal(buildPwaName("ISCAE", "18ème Promotion", "الدفعة 18", false), "ISCAE — الدفعة 18");
});
test("أيقونة Cloudinary مربعة بحجمها وبصيغة PNG", () => {
  const u192 = cloudinaryPwaIconUrl(LOGO, "192");
  assert.match(
    u192,
    /^https:\/\/res\.cloudinary\.com\/lnox8zzd\/image\/upload\/c_fit,w_142,h_142\/c_pad,w_192,h_192,b_rgb:000000\/f_png\/public_assets\//,
  );
  assert.match(cloudinaryPwaIconUrl(LOGO, "512"), /c_pad,w_512,h_512/);
  assert.match(cloudinaryPwaIconUrl(LOGO, "maskable"), /c_fit,w_287,h_287\/c_pad,w_512,h_512/);
});
test("يحافظ على رقم النسخة v123 في الرابط", () => {
  const u = cloudinaryPwaIconUrl(
    "https://res.cloudinary.com/abc/image/upload/v1700000000/x/y.png",
    "512",
  );
  assert.ok(u.endsWith("/f_png/v1700000000/x/y.png"));
});
test("شعارات غير Cloudinary أو خطرة تُرفض", () => {
  for (const bad of [
    null,
    "",
    "promotions/abc/logos/x.jpg",
    "http://res.cloudinary.com/a/image/upload/x.png",
    "https://evil.com/image/upload/x.png",
    "https://res.cloudinary.com.evil.com/a/image/upload/x.png",
    "https://res.cloudinary.com/a/image/upload/../../x.png",
    "https://res.cloudinary.com/a/video/upload/x.mp4",
  ]) {
    assert.equal(cloudinaryPwaIconUrl(bad, "512"), null, String(bad));
    assert.equal(isCloudinaryLogo(bad), false);
  }
});
test("الأيقونات الثابتة الاحتياطية معرّفة", () => {
  assert.equal(STATIC_PWA_ICONS["192"].src, "/site/icon-192.png");
  assert.equal(STATIC_PWA_ICONS.maskable.sizes, "512x512");
});

import { readFileSync } from "node:fs";
test("مسار المانيفست يستعمل الاسم القصير ولا يستعمل اسم المؤسسة الكامل", () => {
  const src = readFileSync(
    new URL("../src/routes/api/public/promo/manifest.ts", import.meta.url),
    "utf8",
  );
  assert.match(src, /buildPwaName\(short, labelFr, labelAr/);
  assert.doesNotMatch(src, /name = institution\?\.name_fr\s*\?/);
});
