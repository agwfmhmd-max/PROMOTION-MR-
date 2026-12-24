// Developer: Mohamed Dah Agove
// قاعدة بيانات Supabase وهمية: تُحقن قبل تحميل الصفحة فلا يحتاج أي اختبار محلي إلى حساب أو اتصال.
const STUB = `
(function(){
  const q=()=>{const o={then:(r)=>r({data:null,error:null})};return new Proxy(o,{get:(t,k)=>k==='then'?t.then:()=>q()})};
  window.supabase={createClient:()=>({
    from:(t)=>(window.__stubFrom?window.__stubFrom(t):q()), rpc:(n,a)=>{(window.__rpcCalls=window.__rpcCalls||[]).push([n,a]);return window.__stubRpc?window.__stubRpc(n,a):q()},
    auth:{getSession:()=>Promise.resolve({data:{session:null}}),onAuthStateChange:(cb)=>{window.__authListeners=window.__authListeners||[];window.__authListeners.push(cb);return {data:{subscription:{unsubscribe(){}}}}},getUser:()=>Promise.resolve({data:{user:null}})},
    channel:()=>({on(){return this},subscribe(){return this}}), removeChannel(){},
    functions:{invoke:()=>q()}, storage:{from:()=>({createSignedUrl:()=>q()})}
  })};
})();`;

/** يفتح الموقع المحلي مع Supabase وهمي ويمنع أي طلب خارجي (الشبكة لا تؤثر على النتائج). */
export async function openSite(page, path = "/site/index.html?promo=18") {
  await page.addInitScript(STUB);
  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (url.startsWith("http://127.0.0.1:4173/api/public/tenant-token"))
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          promotion: { id: "e2e-promo-18", number: 18, slug: "iscae-promo-18", name_ar: "اختبار", name_fr: "Test" },
        }),
      });
    if (url.startsWith("http://127.0.0.1:4173")) return route.continue();
    if (/supabase/i.test(url) && /\.js(\?|$)/.test(url)) return route.fulfill({ status: 200, contentType: "application/javascript", body: STUB });
    return route.abort();
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
  await page.goto(path);
  await page.waitForFunction(
    () => typeof state !== "undefined" && typeof tabsForRole === "function" && TENANT.ready && !TENANT.notFound && state.publicLoaded === true,
  );
  return { errors };
}

export const emitAuthEvent = (page, event, session) =>
  page.evaluate(({ event, session }) => (window.__authListeners || []).forEach((listener) => listener(event, session)), { event, session });

export const ROLES = {
  head: { role: "super_admin", is_platform: false },        // رئيس دفعة
  platform: { role: "super_admin", is_platform: true },     // المشرف الرئيسي
  dept: { role: "dept_admin", is_platform: false, specialty_id: "x" }, // مشرف تخصص
};

export const tabsOf = (page, me) =>
  page.evaluate((who) => { state.me = who; return tabsForRole().map((t) => t.k); }, me);
