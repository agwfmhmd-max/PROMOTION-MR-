// Developer: Mohamed Dah Agove
import { test, expect } from "@playwright/test";
import { openSite, ROLES } from "./helpers.mjs";

test.describe("ظهور الفئات", () => {
  test.beforeEach(async ({ page }) => { await openSite(page); });

  test("مخفية للزائر قبل تأكيد الإعدادات من الخادم", async ({ page }) => {
    const v = await page.evaluate(() => { state.me = null; state.categoryVisibilityPending = true; state.settings = { show_category_a: true }; return categoryVisible("A"); });
    expect(v).toBe(false);
  });

  test("مخفية للزائر إذا أُطفئ المفتاح العام حتى لو فئة A مفعّلة", async ({ page }) => {
    const v = await page.evaluate(() => { state.me = null; state.categoryVisibilityPending = false; state.settings = { show_category_stats: false, show_category_a: true }; return categoryVisible("A"); });
    expect(v).toBe(false);
  });

  test("لا تظهر الفئة إلا إذا أكّد الخادم القيمة true صراحة", async ({ page }) => {
    const r = await page.evaluate(() => {
      state.me = null; state.categoryVisibilityPending = false;
      state.settings = { show_category_stats: true, show_category_a: true, show_category_b: false };
      return [categoryVisible("A"), categoryVisible("B"), categoryVisible("C")]; // C غير معرّفة
    });
    expect(r).toEqual([true, false, false]);
  });

  test("رئيس الدفعة والمشرف الرئيسي يرون الفئة دائماً", async ({ page }) => {
    for (const me of [ROLES.head, ROLES.platform]) {
      const v = await page.evaluate((who) => { state.me = who; state.categoryVisibilityPending = false; state.settings = { show_category_stats: false }; return categoryVisibleToStaff("A"); }, me);
      expect(v).toBe(true);
    }
  });
});
