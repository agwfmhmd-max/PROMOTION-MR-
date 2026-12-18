// Developer: Mohamed Dah Agove
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:https";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

const execFileAsync = promisify(execFile);
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const chromium = process.env.CHROMIUM_BIN || "/usr/bin/chromium";
const source = readFileSync(resolve(root, "public/site/index.html"), "utf8");
const fixturePath = resolve(root, "tests/fixtures/logo-guard.html");
const fixtureTemplate = readFileSync(fixturePath, "utf8");
const serviceWorker = readFileSync(resolve(root, "public/site/service-worker.js"), "utf8");
const testDir = mkdtempSync(join(tmpdir(), "promo-logo-guard-"));
let server;
let baseUrl;

function extractMarker(text, start, end) {
  const from = text.indexOf(start);
  const to = text.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `Missing source markers: ${start} / ${end}`);
  return text.slice(from + start.length, to).trim();
}

const guardCss = extractMarker(source, "/* LOGO_GUARD_CSS_START */", "/* LOGO_GUARD_CSS_END */");
const guardScript = extractMarker(source, "/* LOGO_GUARD_SCRIPT_START */", "/* LOGO_GUARD_SCRIPT_END */");
const preloadScript = extractMarker(source, "/* LOGO_GUARD_PRELOAD_START */", "/* LOGO_GUARD_PRELOAD_END */");
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" rx="12" fill="#167c80"/></svg>');

before(async () => {
  const keyPath = join(testDir, "localhost.key");
  const certPath = join(testDir, "localhost.crt");
  await execFileAsync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", keyPath, "-out", certPath, "-days", "1", "-subj", "/CN=127.0.0.1"]);
  server = createServer({ key: readFileSync(keyPath), cert: readFileSync(certPath) }, (request, response) => {
    const pathname = new URL(request.url || "/", "https://127.0.0.1").pathname;
    const sendSvg = () => {
      response.writeHead(200, { "content-type": "image/svg+xml", "cache-control": "no-store" });
      response.end(svg);
    };
    if (pathname === "/") {
      const html = fixtureTemplate
        .replace("__LOGO_GUARD_CSS__", guardCss)
        .replace("__LOGO_GUARD_PRELOAD_RUNNER__", preloadScript);
      response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      response.end(html);
    } else if (pathname === "/logo-guard.js") {
      response.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
      response.end(guardScript);
    } else if (pathname === "/slow.png") {
      setTimeout(sendSvg, 350);
    } else if (["/fallback-good.png", "/stable.png"].includes(pathname)) {
      sendSvg();
    } else {
      response.writeHead(404, { "content-type": "text/plain", "cache-control": "no-store" });
      response.end("not found");
    }
  });
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  baseUrl = `https://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolveClose) => server.close(resolveClose));
  rmSync(testDir, { recursive: true, force: true });
});

async function runBrowser() {
  const userDataDir = mkdtempSync(join(tmpdir(), "promo-logo-chromium-"));
  try {
    const { stdout } = await execFileAsync(chromium, [
      "--headless=new",
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--disable-gpu",
      "--disable-extensions",
      "--no-first-run",
      "--no-default-browser-check",
      "--ignore-certificate-errors",
      `--user-data-dir=${userDataDir}`,
      "--virtual-time-budget=20000",
      "--dump-dom",
      baseUrl,
    ], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 40000, maxBuffer: 4 * 1024 * 1024 });
    const match = stdout.match(/<pre id="test-results">([A-Za-z0-9+/=]+)<\/pre>/);
    assert.ok(match, `Chromium did not publish logo test results. Output began: ${stdout.slice(0, 500)}`);
    return JSON.parse(Buffer.from(match[1], "base64").toString("utf8"));
  } finally {
    rmSync(userDataDir, { recursive: true, force: true });
  }
}

test("browser: logo guard handles delayed load, failures, stale cache and recovery", { timeout: 45000 }, async () => {
  const result = await runBrowser();
  assert.equal(result.error, undefined, JSON.stringify(result, null, 2));
  for (const check of [
    "legacyCacheRemoved",
    "hiddenBeforeLoad",
    "shownAfterLoad",
    "savedAfterSuccess",
    "keptCacheWhenLogoUnchanged",
    "clearedCacheWhenLogoChanged",
    "expiredCacheRemoved",
    "signedCacheRemoved",
    "validPreloadCreated",
    "failedPreloadCacheRemoved",
    "fallbackLoadRestoresAlt",
    "fallbackNotRemembered",
    "doubleFailureUsesAccessiblePlaceholder",
    "retryRemovesPlaceholder",
  ]) assert.equal(result[check], true, `${check}: ${JSON.stringify(result, null, 2)}`);
});

test("service worker advances the logo-guard cache generation", () => {
  assert.match(serviceWorker, /iscae-shell-cache-v27-logo-guard-stats-hardening-20261218/);
});
