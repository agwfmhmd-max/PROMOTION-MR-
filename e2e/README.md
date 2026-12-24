# اختبارات Playwright

## التشغيل الأول (مرة واحدة)
```
npm install
npx playwright install chromium
```

## الاستخدام اليومي
```
npm run test:e2e              # كل الاختبارات المحلية (هاتف + حاسوب)
npx playwright test roles     # ملف واحد فقط
npx playwright test --project=mobile
npm run test:e2e:ui           # واجهة تفاعلية لمشاهدة كل خطوة
npm run test:e2e:report       # عرض تقرير آخر تشغيل
```

## فحص الموقع المنشور
```
E2E_LIVE_URL=https://www.promomr.com npm run test:e2e
E2E_MIN_CACHE_VERSION=27 E2E_LIVE_URL=https://www.promomr.com npx playwright test live
```
(على ويندوز PowerShell: `$env:E2E_LIVE_URL="https://www.promomr.com"; npm run test:e2e`)

## ماذا تغطي
- `roles.spec` — تبويبات اللوحة لكل دور (رئيس الدفعة بلا إحصائيات، المشرف الرئيسي معها).
- `categories.spec` — منطق إخفاء/إظهار الفئات.
- `logo-guard.spec` — لا نص بديل ولا صورة مكسورة أثناء تحميل الشعار.
- `live.spec` — خريطة الموقع ونسخة الكاش على الموقع المنشور (اختياري).

## إضافة اختبار جديد
انسخ أي ملف `*.spec.mjs`، واستعمل `openSite(page)` من `helpers.mjs` ثم `page.evaluate(...)` للتحقق. القاعدة وهمية فلا تلمس بيانات حقيقية.
