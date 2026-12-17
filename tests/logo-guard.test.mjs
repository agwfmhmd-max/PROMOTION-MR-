// Developer: Mohamed Dah Agove
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const html = readFileSync("public/site/index.html", "utf8");
const serviceWorker = readFileSync("public/site/service-worker.js", "utf8");

test("promotion logos stay hidden until loaded and fall back safely on errors", () => {
  assert.match(html, /img\.logo-guard\{opacity:0/);
  assert.match(html, /function logoGuardMarkReady\(img\)/);
  assert.match(html, /img\.alt = alt \|\| ""/);
  assert.match(html, /document\.addEventListener\("error", \(e\) =>/);
  assert.match(html, /t\.src = defaultPromoLogoDataUrl\(\)/);
  assert.match(html, /function setGuardedLogo\(img, src, alt\)/);
  assert.match(html, /setGuardedLogo\(brandLogo,/);
  assert.match(html, /logo-guard" src="\$\{esc\(url\)\}" alt=""/);
});

test("stable public logos preload on the next visit without caching signed URLs", () => {
  assert.match(html, /window\.__pmEntrySelector = location\.host/);
  assert.match(html, /localStorage\.getItem\("pm-logo:"/);
  assert.match(html, /pl\.rel = "preload"; pl\.as = "image"/);
  assert.match(html, /function rememberPromoLogo\(url\)/);
  assert.ok(html.includes("/token=|\\/sign\\//i"));
  assert.match(html, /localStorage\.setItem\("pm-logo:"/);
});

test("logo visual update advances the app-shell cache version", () => {
  assert.match(serviceWorker, /iscae-shell-cache-v25-logo-guard-20261217/);
});
