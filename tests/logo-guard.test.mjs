// Developer: Mohamed Dah Agove
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const html = readFileSync("public/site/index.html", "utf8");
const serviceWorker = readFileSync("public/site/service-worker.js", "utf8");

test("promotion logos stay hidden until loaded and fall back safely on errors", () => {
  assert.match(html, /img\.logo-guard\{opacity:0/);
  assert.doesNotMatch(html, /\.brand-logo-img\.logo-guard,.brand-logo img\.logo-guard\{opacity:1/);
  assert.doesNotMatch(html, /logoGuardSafety/);
  assert.match(html, /function logoGuardMarkReady\(img\)/);
  assert.match(html, /img\.alt = alt \|\| ""/);
  assert.match(html, /function handleGuardedLogoError\(img\)/);
  assert.match(html, /document\.addEventListener\("error", \(e\) => handleGuardedLogoError\(e\.target\), true\)/);
  assert.match(html, /const fallback = defaultPromoLogoDataUrl\(\)/);
  assert.match(html, /function showGuardedLogoFailure\(img\)/);
  assert.match(html, /function setGuardedLogo\(img, src, alt\)/);
  assert.match(html, /function clearRememberedPromoLogoIfChanged\(nextUrl\)/);
  assert.match(html, /clearRememberedPromoLogoIfChanged\(url\)/);
  assert.match(html, /setGuardedLogo\(brandLogo,/);
  assert.match(html, /logo-guard" src="\$\{esc\(url\)\}" alt=""/);
});

test("stable public logos preload on the next visit without caching signed URLs", () => {
  assert.match(html, /window\.__pmEntrySelector = location\.host/);
  assert.match(html, /const key = window\.__pmEntrySelector \? "pm-logo:" \+ window\.__pmEntrySelector : ""/);
  assert.match(html, /localStorage\.getItem\(logoCacheKey\)/);
  assert.match(html, /pl\.rel = "preload"; pl\.as = "image"/);
  assert.match(html, /function rememberPromoLogo\(url\)/);
  assert.ok(html.includes("/token=|\\/sign\\//i"));
  assert.match(html, /localStorage\.setItem\(key, JSON\.stringify\(\{ version: 2, url: parsed\.href, savedAt: Date\.now\(\) \}\)\)/);
  assert.match(html, /savedAt: Date\.now\(\)/);
  assert.match(html, /cachedLogo\.savedAt < 7 \* 86400000/);
});

test("logo visual update advances the app-shell cache version", () => {
  assert.match(serviceWorker, /iscae-shell-cache-v27-logo-guard-stats-hardening-20261218/);
});
