// Developer: Mohamed Dah Agove
import { test, expect } from "@playwright/test";
import { openSite } from "./helpers.mjs";

const OK_IMG = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='10'%3E%3Crect width='10' height='10' fill='blue'/%3E%3C/svg%3E";

test.describe("حارس شعار الدفعة (لا وميض ولا صورة مكسورة)", () => {
  test.beforeEach(async ({ page }) => { await openSite(page); });

  test("لا يظهر النص البديل أثناء التحميل ثم يظهر الشعار", async ({ page }) => {
    const r = await page.evaluate(async (src) => {
      const host = document.createElement("div"); document.body.appendChild(host);
      host.innerHTML = promoLogoHTML(src, 18, "hero2-logo-img");
      const img = host.querySelector("img");
      const during = { alt: img.alt, ready: img.classList.contains("is-ready") };
      await new Promise((r) => setTimeout(r, 400));
      return { during, after: { alt: img.alt, ready: img.classList.contains("is-ready") } };
    }, OK_IMG);
    expect(r.during.alt).toBe("");           // لا نص بديل قبل الاكتمال
    expect(r.after.ready).toBe(true);        // يصبح جاهزاً بعد التحميل
    expect(r.after.alt).not.toBe("");        // يعود النص البديل لقارئات الشاشة
  });

  test("عند فشل الرابط يُستبدل بشعار الدفعة المولَّد دون أيقونة مكسورة", async ({ page }) => {
    const r = await page.evaluate(async () => {
      const host = document.createElement("div"); document.body.appendChild(host);
      host.innerHTML = promoLogoHTML("http://127.0.0.1:4173/does-not-exist.png", 18, "hero2-logo-img");
      const img = host.querySelector("img");
      await new Promise((r) => setTimeout(r, 800));
      return { ready: img.classList.contains("is-ready"), src: img.src.slice(0, 15), alt: img.alt, ok: img.naturalWidth > 0 };
    });
    expect(r.ready).toBe(true);
    expect(r.src).toBe("data:image/svg+");
    expect(r.ok).toBe(true);
  });

  test("setGuardedLogo يعمل على الصورة الثابتة في الترويسة", async ({ page }) => {
    const r = await page.evaluate(async (src) => {
      const img = document.getElementById("brandLogoImg");
      setGuardedLogo(img, src, "اسم الدفعة");
      const during = img.alt;
      await new Promise((r) => setTimeout(r, 300));
      return { during, ready: img.classList.contains("is-ready"), alt: img.alt };
    }, OK_IMG);
    expect(r.during).toBe("");
    expect(r.ready).toBe(true);
    expect(r.alt).toBe("اسم الدفعة");
  });
});
