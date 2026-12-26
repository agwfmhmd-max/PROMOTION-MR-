// Developer: Mohamed Dah Agove
import { test, expect } from "@playwright/test";
import { openSite } from "./helpers.mjs";

test.describe("أيقونة مساحة الخريج وتحديث الملفات", () => {
  test("الكود المقدَّم لا يحتوي النجمة القديمة ويحتوي قبعة التخرج", async ({ page }) => {
    await openSite(page);
    const src = await page.evaluate(async () =>
      (await fetch("/site/graduate-features.js?v=32", { cache: "no-store" })).text(),
    );
    expect(src).not.toContain("✦");
    expect(src).toMatch(/graduate-intro-mark" aria-hidden="true"><svg/);
  });

  test("وسوم السكربتات تحمل رقم النسخة (?v=) لكسر الكاش", async ({ page }) => {
    await openSite(page);
    const tags = await page.evaluate(() =>
      [...document.querySelectorAll("script[src]")]
        .map((s) => s.getAttribute("src"))
        .filter((s) =>
          /\/site\/(graduate-loader|graduation-photos|payment-invoices|cloudinary-media)\.js/.test(
            s,
          ),
        ),
    );
    expect(tags.length).toBeGreaterThanOrEqual(4);
    for (const t of tags) expect(t).toMatch(/\?v=\d+$/);
  });

  test("خدمة العمل لا تنقل كود الواجهة القديم بين النسخ", async ({ page }) => {
    await openSite(page);
    const sw = await page.evaluate(async () =>
      (await fetch("/site/service-worker.js", { cache: "no-store" })).text(),
    );
    expect(sw).toContain("keepAcrossBuilds");
    expect(sw).toMatch(/\.\(\?:woff2\?\|ttf\|otf\)/);
    expect(sw).toContain("ASSET_TIMEOUT_MS");
  });
});
