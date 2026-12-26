// Developer: Mohamed Dah Agove
import { test, expect } from "@playwright/test";

/**
 * فحوص خفيفة على الموقع المنشور — تُتخطّى تلقائياً إلا إذا ضبطت:
 *   E2E_LIVE_URL=https://www.promomr.com
 * (لا تحتاج حسابات ولا تغيّر أي بيانات.)
 */
const LIVE = process.env.E2E_LIVE_URL;
test.describe("الموقع المنشور", () => {
  test.skip(!LIVE, "اضبط E2E_LIVE_URL لتشغيل هذه الفحوص");

  test("خريطة الموقع تعمل وتعيد XML", async ({ request }) => {
    const res = await request.get(`${LIVE}/sitemap.xml`);
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toContain("xml");
    const body = await res.text();
    expect(body).toContain("<urlset");
    expect(body).toContain(`${LIVE.replace(/\/$/, "")}/`);
  });

  test("الصفحة الرئيسية تستجيب", async ({ request }) => {
    expect((await request.get(`${LIVE}/`)).status()).toBe(200);
  });

  test("نسخة الكاش المنشورة هي الأحدث", async ({ request }) => {
    const res = await request.get(`${LIVE}/site/service-worker.js?x=${Date.now()}`);
    expect(res.status()).toBe(200);
    const m = (await res.text()).match(/iscae-shell-cache-(v\d+)/);
    expect(m, "لم أجد رقم نسخة الكاش").toBeTruthy();
    const min = Number(process.env.E2E_MIN_CACHE_VERSION || 32);
    expect(Number(m[1].slice(1))).toBeGreaterThanOrEqual(min);
  });
});
