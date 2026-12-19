// Developer: Mohamed Dah Agove
import { test, expect } from "@playwright/test";
import { openSite, ROLES, tabsOf } from "./helpers.mjs";

test.describe("تبويبات لوحة التحكم حسب الدور", () => {
  test.beforeEach(async ({ page }) => { await openSite(page); });

  test("رئيس الدفعة لا يرى الإحصائيات ويرى بقية تبويباته", async ({ page }) => {
    const tabs = await tabsOf(page, ROLES.head);
    expect(tabs).not.toContain("stats");
    for (const k of ["overview", "students", "specialties", "admins", "cards", "notifs", "settings", "exports"]) expect(tabs).toContain(k);
  });

  test("المشرف الرئيسي يرى الإحصائيات", async ({ page }) => {
    expect(await tabsOf(page, ROLES.platform)).toContain("stats");
  });

  test("مشرف التخصص لا يرى الإحصائيات ولا المشرفين", async ({ page }) => {
    const tabs = await tabsOf(page, ROLES.dept);
    expect(tabs).not.toContain("stats");
    expect(tabs).not.toContain("admins");
  });

  test("فتح الإحصائيات برئيس دفعة يعيد إلى نظرة عامة", async ({ page }) => {
    const tab = await page.evaluate(() => {
      state.me = { role: "super_admin", is_platform: false };
      state.tab = "stats";
      try { renderStatsTab(document.createElement("div")); } catch (e) { /* قد يحتاج بيانات؛ المهم الرجوع */ }
      return state.tab;
    });
    expect(tab).toBe("overview");
  });
});
