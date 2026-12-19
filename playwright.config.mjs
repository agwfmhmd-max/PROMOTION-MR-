// Developer: Mohamed Dah Agove
import { defineConfig, devices } from "@playwright/test";

/**
 * اختبارات Playwright لمنصة PROMO MR.
 *  - الاختبارات المحلية: تعمل على نسخة الموقع في public/site مع قاعدة بيانات وهمية (لا تحتاج حسابات ولا إنترنت).
 *  - اختبارات الموقع المنشور (live): لا تعمل إلا إذا ضبطت E2E_LIVE_URL.
 *  - PW_CHROMIUM_PATH (اختياري): مسار متصفح Chromium مثبّت مسبقاً بدل تنزيل متصفح Playwright.
 */
const executablePath = process.env.PW_CHROMIUM_PATH || undefined;

export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: "http://127.0.0.1:4173",
    serviceWorkers: "block",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "node e2e/serve.mjs",
    url: "http://127.0.0.1:4173/site/index.html",
    reuseExistingServer: true,
    timeout: 15_000,
  },
  projects: [
    { name: "mobile", use: { ...devices["Pixel 7"], launchOptions: { executablePath } } },
    { name: "desktop", use: { ...devices["Desktop Chrome"], launchOptions: { executablePath } } },
  ],
});
