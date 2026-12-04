import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { resolve, extname, join } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

const execFileAsync = promisify(execFile);
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const chromium = process.env.CHROMIUM_BIN || "/usr/bin/chromium";
const fixturePath = resolve(root, "tests/fixtures/graduation-photos.html");
const entryFixturePath = resolve(root, "tests/fixtures/graduation-photo-entry.html");
const scriptPath = resolve(root, "public/site/graduation-photos.js");
const sqlPath = resolve(root, "supabase/migrations/20261130080000_graduation_photo_matching.sql");
const adminRoutePath = resolve(root, "src/routes/api/public/admin/create-admin.ts");
const adminUiPath = resolve(root, "public/site/index.html");
const graduateFeaturesPath = resolve(root, "public/site/graduate-features.js");
const committeeMigrationPath = resolve(
  root,
  "supabase/migrations/20261201230000_committee_admins_single_specialty.sql",
);
const server = createServer((request, response) => {
  const pathname = new URL(request.url || "/", "http://127.0.0.1").pathname;
  const file =
    pathname === "/tests/fixtures/graduation-photos.html"
      ? fixturePath
      : pathname === "/tests/fixtures/graduation-photo-entry.html"
        ? entryFixturePath
        : pathname === "/site/graduation-photos.js"
          ? scriptPath
          : pathname === "/site/graduate-features.js"
            ? graduateFeaturesPath
            : null;
  if (!file) {
    response.writeHead(404);
    response.end("not found");
    return;
  }
  const mime =
    extname(file) === ".js" ? "text/javascript; charset=utf-8" : "text/html; charset=utf-8";
  response.writeHead(200, { "content-type": mime, "cache-control": "no-store" });
  response.end(readFileSync(file));
});
let baseUrl;
before(async () => {
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await new Promise((resolveClose) => server.close(resolveClose));
});

async function runBrowser(mode, fixture = "/tests/fixtures/graduation-photos.html") {
  const userDataDir = mkdtempSync(join(tmpdir(), "promo-graduation-chromium-"));
  try {
    const { stdout: html } = await execFileAsync(
      chromium,
      [
        "--headless=new",
        "--no-sandbox",
        "--disable-dev-shm-usage",
        "--disable-gpu",
        "--disable-extensions",
        "--no-first-run",
        "--no-default-browser-check",
        `--user-data-dir=${userDataDir}`,
        "--virtual-time-budget=70000",
        "--dump-dom",
        `${baseUrl}${fixture}?mode=${encodeURIComponent(mode)}`,
      ],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 20000,
        maxBuffer: 8 * 1024 * 1024,
      },
    );
    const match = html.match(/<pre id="test-results">([A-Za-z0-9+/=]+)<\/pre>/);
    assert.ok(
      match,
      `Chromium did not publish a test result. Page output began: ${html.slice(0, 500)}`,
    );
    return JSON.parse(Buffer.from(match[1], "base64").toString("utf8"));
  } finally {
    rmSync(userDataDir, { recursive: true, force: true });
  }
}

test("browser: consent gate, revocation, 500-photo limit, interrupted upload resume and review notification", async () => {
  const result = await runBrowser("all");
  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.equal(result.checks.camera_blocked_without_explicit_consent, true);
  assert.equal(result.checks.revoking_consent_stops_camera_and_blocks_capture, true);
  assert.equal(result.checks.graduate_album_card_mounts_only_once, true);
  assert.equal(result.checks.destructive_face_template_button_removed, true);
  assert.equal(result.checks["501_files_rejected_before_batch_creation"], true);
  assert.equal(result.checks.resume_uses_existing_batch_instead_of_creating_new_one, true);
  assert.equal(result.checks.same_original_file_reuses_idempotent_upload_ticket, true);
  assert.equal(result.checks.published_confirmed_photo_appears_automatically_without_manual_reload, true);
  assert.equal(result.checks.confirmed_review_triggers_graduate_notification, true);
});

test("browser: disabled feature hides graduate album and manager upload controls", async () => {
  const result = await runBrowser("disabled");
  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.equal(result.checks.disabled_hides_graduate_album, true);
  assert.equal(result.checks.disabled_hides_manager_upload, true);
});

test("browser: platform toggle changes only the selected promotion without granting batch-head upload rights", async () => {
  const result = await runBrowser("platform");
  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.equal(result.checks.platform_toggle_targets_selected_promotion, true);
  assert.equal(result.checks.platform_admin_does_not_gain_batch_head_upload_rights, true);
});

test("browser: enabled album does not grant upload or review permissions to dept admins", async () => {
  const result = await runBrowser("dept-admin");
  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.equal(result.checks.enabled_album_remains_visible_to_graduate, true);
  assert.equal(result.checks.dept_admin_cannot_manage_album_upload_or_reviews, true);
});

test("browser: direct album admin entry opens the dedicated role-specific page", async () => {
  for (const mode of ["head-enabled", "head-disabled", "platform", "dept-admin"]) {
    const result = await runBrowser(mode, "/tests/fixtures/graduation-photo-entry.html");
    assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  }
});

test("SQL/API guardrails: consent, promotion enablement, batch cap, review-before-delivery and committee scope", () => {
  const sql = readFileSync(sqlPath, "utf8");
  const adminRoute = readFileSync(adminRoutePath, "utf8");
  const adminUi = readFileSync(adminUiPath, "utf8");
  const graduateFeatures = readFileSync(graduateFeaturesPath, "utf8");
  const script = readFileSync(scriptPath, "utf8");
  const committeeMigration = readFileSync(committeeMigrationPath, "utf8");
  assert.match(sql, /graduation_photos_enabled boolean not null default false/);
  assert.match(sql, /if not public\.is_platform_admin\(\) then raise exception 'FORBIDDEN'/);
  assert.match(sql, /if _consent_version is distinct from 'graduation-face-consent-v1'/);
  assert.match(sql, /_expected_count < 1 or _expected_count > 500/);
  assert.match(sql, /BATCH_CAPACITY_REACHED/);
  assert.match(sql, /b\.status='complete'/);
  assert.match(sql, /m\.status='confirmed'/);
  assert.match(
    sql,
    /if v_best <= 0\.48 and \(v_second is null or v_second - v_best >= 0\.06\) then v_state := 'confirmed';/,
  );
  assert.match(sql, /BATCH_NOT_FINALIZED/);
  assert.match(adminRoute, /if \(!canManagePromotion\(caller, promotionId\)\)/);
  assert.match(adminRoute, /promotion\.single_specialty_enabled === true/);
  assert.match(adminRoute, /promotionSpecialties\.length !== 1/);
  assert.match(adminRoute, /is_committee_admin: isCommitteeAdmin/);
  assert.match(
    adminUi,
    /list\.push\(\{ k: "admins", n: t\(singleSpecialtyOn\(\) \? "tab_committee_admins" : "nav_admins"\) \}\);/,
  );
  assert.match(adminUi, /committee_admins_note:/);
  assert.match(graduateFeatures, /graduationPhotoAdminEntryButton/);
  assert.match(graduateFeatures, /openGraduationPhotoAdmin\(bridge\)/);
  assert.match(
    graduateFeatures,
    /const isPlatformAdmin = bridge\.state\?\.me\?\.is_platform === true/,
  );
  assert.match(graduateFeatures, /_role: 'super_admin'/);
  assert.match(
    script,
    /if \(canManage !== true \|\| !stack\.isConnected \|\| !enabled\(bridge\)\) return/,
  );
  assert.match(script, /stack\.prepend\(card\)/);
  assert.match(committeeMigration, /where role = 'dept_admin' and is_committee_admin = false/);
  assert.match(committeeMigration, /COMMITTEE_ADMIN_SINGLE_SPECIALTY_REQUIRED/);
  assert.match(committeeMigration, /auth\.role\(\) is distinct from 'service_role'/);
});
