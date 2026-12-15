import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const html = readFileSync("public/site/index.html", "utf8");
const night = readFileSync("public/site/night-cards.js", "utf8");
const grad = readFileSync("public/site/graduate-features.js", "utf8");
const mig = readFileSync(
  "supabase/migrations/" + readdirSync("supabase/migrations").find((f) => f.includes("head_payment_permission")),
  "utf8",
);

test("banner text no longer names the main admin", () => {
  const m = html.match(/notif_banner_text:\{ar:"([^"]*)"/);
  assert.ok(m && !m[1].includes("المشرف الرئيسي"));
});

test("a single function marks notifications enabled and hides the banner", () => {
  assert.match(html, /function notifMarkEnabled\(\)/);
  assert.match(night, /notifMarkEnabled\(\)/);
  assert.match(html, /if \(!notifState\.userEnabled\) notifState\.on = false/);
});

test("category visibility fails closed and is not written by the general settings form", () => {
  const categoryFn = html.match(/function categoryVisible\(category\) \{([\s\S]*?)\n\}/);
  assert.ok(categoryFn);
  assert.match(categoryFn[1], /show_category_\$\{String\(category/);
  assert.match(categoryFn[1], /=== true/);
  assert.ok(!/show_category_a: !!f\.show_category_a,/.test(html));
  assert.match(mig, /guard_settings_category_visibility/);
});

test("head can confirm payments only with a platform grant", () => {
  assert.match(mig, /head_can_confirm_payments/);
  assert.match(mig, /can_review_payments\(v\.promotion_id\)/);
  assert.match(grad, /canConfirmPayments/);
});

test("rank is per specialty when several specialties exist", () => {
  assert.match(mig, /student_display_rank/);
  assert.match(html, /function displayRankOf/);
});

test("payment review preserves FIFO ordering and invoice-linked notifications", () => {
  assert.match(mig, /PREVIOUS_REQUEST_UNREVIEWED/);
  assert.match(mig, /current_setting\('promo\.cash_confirm', true\)/);
  assert.match(mig, /select i\.id, i\.receipt_number into v_invoice_id, v_receipt/);
  assert.match(mig, /coalesce\(v_receipt,'—'\)/);
  assert.match(mig, /invoice='\|\|coalesce\(v_invoice_id::text,''\)/);
});
