// Developer: Mohamed Dah Agove
import { test, expect } from "@playwright/test";
import { emitAuthEvent, openSite } from "./helpers.mjs";

/**
 * سياق الدخول: نفس الحساب (نفس البريد وكلمة المرور) يكون مشرفاً رئيسياً وخريجاً.
 *  - الدخول من مساحة الخريج  ← خريج عادي (لا صفحات ولا أدوات المشرف الرئيسي).
 *  - الدخول من صفحة الإدارة  ← صفحة المشرف الرئيسي.
 */
const PLATFORM = { user_id: "u1", role: "super_admin", is_platform: true };
const HEAD = { user_id: "u2", role: "super_admin", is_platform: false, promotion_id: null };

/** يُحاكي جلسة مسجلة ويحمّل ملف المشرف (me) من «قاعدة» وهمية ثم يستدعي loadMe الحقيقية. */
async function runLoadMe(page, { row, uid, stored, intent }) {
  return page.evaluate(async ({ row, uid, stored, intent }) => {
    localStorage.removeItem("pm-auth-context");
    if (stored) localStorage.setItem("pm-auth-context", JSON.stringify(stored));
    if (intent) setAuthContextIntent(intent); else authContextIntent = null;
    window.__stubFrom = () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row }) }) }) });
    window.getTenantAccessToken = async () => "t";
    state.session = { user: { id: uid } };
    await loadMe();
    return {
      me: state.me ? { role: state.me.role, platform: !!state.me.is_platform } : null,
      graduateOnly: state.graduateOnlyContext === true,
      saved: JSON.parse(localStorage.getItem("pm-auth-context") || "null"),
    };
  }, { row, uid, stored, intent });
}

/** يُحاكي SIGNED_IN من باب الخريج ويقرأ الحالة قبل فحص الدور وبعده. */
async function runGraduateDoorSignIn(page, { row, failToken = false }) {
  return page.evaluate(async ({ row, failToken }) => {
    localStorage.removeItem("pm-auth-context");
    state.session = { user: { id: "u1" } };
    state.me = row || null;
    state.graduateOnlyContext = undefined;
    window.__stubFrom = () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) }) });
    window.getTenantAccessToken = async () => {
      if (failToken) throw new Error("tenant token unavailable");
      return "t";
    };
    setAuthContextIntent("graduate");
    for (const listener of window.__authListeners || []) listener("SIGNED_IN", { user: { id: "u1" } });
    const early = PromoMRFeatureBridge.isGraduateOnlyContext();
    await new Promise((resolve) => setTimeout(resolve, 25));
    return {
      early,
      final: PromoMRFeatureBridge.isGraduateOnlyContext(),
      saved: JSON.parse(localStorage.getItem("pm-auth-context") || "null"),
      me: state.me ? { role: state.me.role, platform: !!state.me.is_platform } : null,
    };
  }, { row, failToken });
}

test.describe("سياق الدخول (مشرف رئيسي + خريج بنفس الحساب)", () => {
  test.beforeEach(async ({ page }) => { await openSite(page); });

  test("مشرف رئيسي دخل من مساحة الخريج ← خريج عادي بلا state.me", async ({ page }) => {
    const r = await runLoadMe(page, { row: PLATFORM, uid: "u1", stored: { uid: "u1", ctx: "graduate" } });
    expect(r.me).toBeNull();
    expect(r.graduateOnly).toBe(true);
  });

  test("مشرف رئيسي دخل من صفحة الإدارة ← تظهر صفحته", async ({ page }) => {
    const r = await runLoadMe(page, { row: PLATFORM, uid: "u1", stored: { uid: "u1", ctx: "admin" } });
    expect(r.me).toEqual({ role: "super_admin", platform: true });
    expect(r.graduateOnly).toBe(false);
  });

  test("جلسة قديمة بلا سياق محفوظ ← السلوك السابق (إدارة) حتى لا يُقفل أحد", async ({ page }) => {
    const r = await runLoadMe(page, { row: PLATFORM, uid: "u1" });
    expect(r.me?.platform).toBe(true);
  });

  test("نية الدخول من مساحة الخريج تُطبَّق فوراً وتُحفظ", async ({ page }) => {
    const r = await runLoadMe(page, { row: PLATFORM, uid: "u1", intent: "graduate" });
    expect(r.me).toBeNull();
    expect(r.graduateOnly).toBe(true);
    expect(r.saved).toEqual({ uid: "u1", ctx: "graduate" });
  });

  test("الدخول من صفحة الإدارة بعد دخول الخريج يعيد صفحة المشرف الرئيسي", async ({ page }) => {
    const r = await runLoadMe(page, { row: PLATFORM, uid: "u1", stored: { uid: "u1", ctx: "graduate" }, intent: "admin" });
    expect(r.me?.platform).toBe(true);
    expect(r.saved).toEqual({ uid: "u1", ctx: "admin" });
  });

  test("سياق محفوظ لمستخدم آخر لا يؤثر", async ({ page }) => {
    const r = await runLoadMe(page, { row: PLATFORM, uid: "u1", stored: { uid: "OTHER", ctx: "graduate" } });
    expect(r.me?.platform).toBe(true);
  });

  test("رئيس الدفعة (غير المنصة) لا يتأثر: يبقى كما كان", async ({ page }) => {
    const r = await runLoadMe(page, { row: HEAD, uid: "u2", stored: { uid: "u2", ctx: "graduate" } });
    expect(r.me).toEqual({ role: "super_admin", platform: false });
    expect(r.graduateOnly).toBe(false);
  });

  test("SIGNED_IN من مساحة الخريج يحفظ السياق ويخفي المشرف الرئيسي الحالي", async ({ page }) => {
    await page.evaluate(() => {
      state.me = { ...{ user_id: "u1", role: "super_admin", is_platform: true } };
      state.graduateOnlyContext = false;
      setAuthContextIntent("graduate");
    });
    await emitAuthEvent(page, "SIGNED_IN", { user: { id: "u1" } });
    const r = await page.evaluate(() => ({
      me: state.me,
      graduateOnly: state.graduateOnlyContext === true,
      saved: JSON.parse(localStorage.getItem("pm-auth-context") || "null"),
    }));
    expect(r.me).toBeNull();
    expect(r.graduateOnly).toBe(true);
    expect(r.saved).toEqual({ uid: "u1", ctx: "graduate" });
  });

  test("الدخول الفوري من مساحة الخريج يخفي المشرف الرئيسي ويبقيه مخفياً بعد حسم الدور", async ({ page }) => {
    const r = await runGraduateDoorSignIn(page, { row: PLATFORM });
    expect(r.early).toBe(true);
    expect(r.final).toBe(true);
    expect(r.me).toBeNull();
    expect(r.saved).toEqual({ uid: "u1", ctx: "graduate" });
  });

  test("الدخول الفوري لرئيس دفعة يخفي أدواته مؤقتاً ثم يعيدها بعد حسم الدور", async ({ page }) => {
    const head = { user_id: "u1", role: "super_admin", is_platform: false, promotion_id: "p18" };
    const r = await runGraduateDoorSignIn(page, { row: head });
    expect(r.early).toBe(true);
    expect(r.final).toBe(false);
    expect(r.me).toEqual({ role: "super_admin", platform: false });
  });

  test("فشل فحص نوع الحساب بعد دخول الخريج يبقي أدوات الإدارة مخفية احتياطياً", async ({ page }) => {
    const r = await runGraduateDoorSignIn(page, { row: PLATFORM, failToken: true });
    expect(r.early).toBe(true);
    expect(r.final).toBe(true);
    expect(r.me).toBeNull();
  });

  test("السياق المحفوظ للخريج يخفي الأدوات قبل اكتمال تحميل ملف الحساب", async ({ page }) => {
    const r = await page.evaluate(() => {
      localStorage.setItem("pm-auth-context", JSON.stringify({ uid: "u1", ctx: "graduate" }));
      state.session = { user: { id: "u1" } };
      state.graduateOnlyContext = undefined;
      return PromoMRFeatureBridge.isGraduateOnlyContext();
    });
    expect(r).toBe(true);
  });

  test("SIGNED_OUT يمسح السياق ويعيد الحالة إلى الوضع العام", async ({ page }) => {
    await page.evaluate(() => {
      localStorage.setItem("pm-auth-context", JSON.stringify({ uid: "u1", ctx: "graduate" }));
      state.session = { user: { id: "u1" } };
      state.me = { ...{ user_id: "u1", role: "super_admin", is_platform: true } };
      state.graduateOnlyContext = true;
    });
    await emitAuthEvent(page, "SIGNED_OUT", null);
    const r = await page.evaluate(() => ({
      me: state.me,
      graduateOnly: state.graduateOnlyContext === true,
      session: state.session,
      saved: localStorage.getItem("pm-auth-context"),
    }));
    expect(r.me).toBeNull();
    expect(r.graduateOnly).toBe(false);
    expect(r.session).toBeNull();
    expect(r.saved).toBeNull();
  });

  test("تسجيل الخروج يمسح السياق", async ({ page }) => {
    const left = await page.evaluate(() => {
      localStorage.setItem("pm-auth-context", JSON.stringify({ uid: "u1", ctx: "graduate" }));
      clearAuthContext();
      return localStorage.getItem("pm-auth-context");
    });
    expect(left).toBeNull();
  });
});
