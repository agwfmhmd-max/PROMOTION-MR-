import { test, expect } from "@playwright/test";
import { openSite, ROLES } from "./helpers.mjs";

/** شارة المطوّر MDA في التذييل: تصميم مضيء + رابط/واتساب يضبطه المشرف الرئيسي */
test.describe("شارة MDA", () => {
  test.beforeEach(async ({ page }) => { await openSite(page); });

  const badge = (page) => page.evaluate(() => {
    const el = document.getElementById("mdaBadge");
    return { text: el.querySelector(".mda-t").textContent, href: el.getAttribute("href"), target: el.getAttribute("target"), rel: el.getAttribute("rel"), isStatic: el.classList.contains("is-static"), label: el.getAttribute("aria-label") };
  });
  const apply = (page, cfg) => page.evaluate((c) => { siteCredit = normalizeSiteCredit(c); renderSiteCreditBadge(); }, cfg);

  test("الوضع الافتراضي: واتساب كما كان", async ({ page }) => {
    await page.evaluate(() => renderSiteCreditBadge());
    const b = await badge(page);
    expect(b.text).toBe("MDA");
    expect(b.href).toBe("https://wa.me/22220479962");
    expect(b.target).toBe("_blank");
    expect(b.rel).toContain("noopener");
  });

  test("رابط مخصص يفتح في تبويب جديد", async ({ page }) => {
    await apply(page, { label: "Dev", mode: "url", url: "https://example.com/x?y=1" });
    const b = await badge(page);
    expect(b).toMatchObject({ text: "Dev", href: "https://example.com/x?y=1", target: "_blank", isStatic: false });
  });

  test("رقم واتساب جديد (يُنظَّف من الرموز)", async ({ page }) => {
    await apply(page, { label: "MDA", mode: "whatsapp", whatsapp: "+222 20-47-99-62" });
    expect((await badge(page)).href).toBe("https://wa.me/22220479962");
  });

  test("بلا رابط: شارة ثابتة غير قابلة للنقر", async ({ page }) => {
    await apply(page, { label: "MDA", mode: "none" });
    const b = await badge(page);
    expect(b.href).toBeNull();
    expect(b.isStatic).toBe(true);
  });

  test("رابط خطير (javascript:) يُرفض ولا يصير href", async ({ page }) => {
    await apply(page, { label: "X", mode: "url", url: "javascript:alert(1)" });
    const b = await badge(page);
    expect(b.href).toBeNull();
    expect(b.isStatic).toBe(true);
  });

  test("النص الظاهر يُعرض كنص لا كـ HTML", async ({ page }) => {
    await apply(page, { label: "<img src=x onerror=alert(1)>", mode: "none" });
    const html = await page.evaluate(() => document.getElementById("mdaBadge").innerHTML);
    expect(html).not.toContain("<img");
  });

  test("نافذة الإعداد للمشرف الرئيسي فقط", async ({ page }) => {
    const none = await page.evaluate((me) => { state.me = me; openSiteCreditAdmin(); return document.getElementById("scSave") ? "opened" : "closed"; }, ROLES.head);
    expect(none).toBe("closed");
    const opened = await page.evaluate((me) => { state.me = me; openSiteCreditAdmin(); return document.getElementById("scSave") ? "opened" : "closed"; }, ROLES.platform);
    expect(opened).toBe("opened");
  });

  test("الحفظ يرسل القيم الصحيحة ويحدّث الشارة فوراً", async ({ page }) => {
    const r = await page.evaluate(async (me) => {
      state.me = me;
      window.__stubRpc = () => Promise.resolve({ data: null, error: null });
      openSiteCreditAdmin();
      document.getElementById("scLabel").value = "PROMO";
      const sel = document.getElementById("scMode"); sel.value = "url"; sel.dispatchEvent(new Event("change"));
      document.getElementById("scUrl").value = "https://promomr.com/contact";
      document.getElementById("scSave").click();
      await new Promise((r) => setTimeout(r, 200));
      const call = window.__rpcCalls.filter((c) => c[0] === "platform_set_site_credit").pop();
      return { call, href: document.getElementById("mdaBadge").getAttribute("href"), text: document.querySelector("#mdaBadge .mda-t").textContent };
    }, ROLES.platform);
    expect(r.call[1]).toEqual({ _label: "PROMO", _mode: "url", _whatsapp: null, _url: "https://promomr.com/contact" });
    expect(r.href).toBe("https://promomr.com/contact");
    expect(r.text).toBe("PROMO");
  });

  test("حقول غير صالحة لا تُرسل", async ({ page }) => {
    const calls = await page.evaluate(async (me) => {
      state.me = me; window.__rpcCalls = [];
      openSiteCreditAdmin();
      document.getElementById("scMode").value = "whatsapp";
      document.getElementById("scWa").value = "abc";
      document.getElementById("scSave").click();
      await new Promise((r) => setTimeout(r, 100));
      return window.__rpcCalls.filter((c) => c[0] === "platform_set_site_credit").length;
    }, ROLES.platform);
    expect(calls).toBe(0);
  });

  test("لقطات التصميم (فاتح/داكن)", async ({ page }, info) => {
    for (const theme of ["dark", "light"]) {
      await page.evaluate((t) => { document.documentElement.classList.toggle("dark", t === "dark"); document.getElementById("mdaBadge").scrollIntoView(); }, theme);
      await page.waitForTimeout(300);
      await page.locator("footer").first().screenshot({ path: `test-results/mda-${theme}-${info.project.name}.png` });
    }
  });
});
