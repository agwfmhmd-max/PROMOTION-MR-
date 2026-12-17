// Developer: Mohamed Dah Agove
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
const safetySqlPath = resolve(
  root,
  "supabase/migrations/20261205080000_graduation_photo_safety_and_uploader.sql",
);
const adminRoutePath = resolve(root, "src/routes/api/public/admin/create-admin.ts");
const cleanupRoutePath = resolve(
  root,
  "src/routes/api/public/graduate-photos/cleanup-unmatched.ts",
);
const pushRoutePath = resolve(root, "src/routes/api/public/push/graduate-status.ts");
const serviceWorkerPath = resolve(root, "public/site/service-worker.js");
const adminUiPath = resolve(root, "public/site/index.html");
const graduateFeaturesPath = resolve(root, "public/site/graduate-features.js");
const tighterFaceMigrationPath = resolve(
  root,
  "supabase/migrations/20261216120000_graduate_dual_role_category_tighter_face_matching.sql",
);
const finalFacePolicyMigrationPath = resolve(
  root,
  "supabase/migrations/20261216150000_confirm_all_face_matches_except_very_weak.sql",
);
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
  assert.equal(
    result.checks.published_confirmed_photo_appears_automatically_without_manual_reload,
    true,
  );
  assert.equal(result.checks.confirmed_review_triggers_graduate_notification, true);
  assert.equal(result.checks.completed_batch_attempts_unmatched_cleanup, true);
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
  for (const mode of [
    "head-enabled",
    "head-disabled",
    "platform",
    "dept-admin",
    "uploader-enabled",
  ]) {
    const result = await runBrowser(mode, "/tests/fixtures/graduation-photo-entry.html");
    assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  }
});

test("browser: assigned uploader can upload and clean up but cannot review or delegate", async () => {
  const result = await runBrowser("uploader-only");
  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.equal(result.checks.assigned_uploader_can_upload, true);
  assert.equal(result.checks.assigned_uploader_cannot_review_or_assign, true);
  assert.equal(result.checks.assigned_uploader_batch_completes_and_cleanup_is_attempted, true);
  assert.equal(result.checks.assigned_uploader_never_sees_review_queue, true);
});

test("browser: push status distinguishes sent, no subscription, expired, failed, and duplicate", async () => {
  for (const mode of ["push-sent", "push-none", "push-expired", "push-failed", "push-duplicate"]) {
    const result = await runBrowser(mode);
    assert.equal(result.ok, true, `${mode}: ${JSON.stringify(result, null, 2)}`);
    assert.equal(result.checks[`${mode}_status_is_truthful`], true);
  }
});

test("browser: partial cleanup reports remaining eligible photos without claiming completion", async () => {
  const result = await runBrowser("cleanup-partial");
  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.equal(
    result.checks.partial_cleanup_reports_remaining_queue_without_claiming_completion,
    true,
  );
});

test("browser: cleanup API failure is not shown as successful completion", async () => {
  const result = await runBrowser("cleanup-unavailable");
  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.equal(result.checks.cleanup_error_never_reports_false_completion, true);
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
  assert.match(graduateFeatures, /_role:\s*["']super_admin["']/);
  assert.match(
    script,
    /if \(\(!canUpload && !canReview\) \|\| !stack\.isConnected \|\| !enabled\(bridge\)\) return/,
  );
  assert.match(script, /stack\.prepend\(card\)/);
  assert.match(committeeMigration, /where role = 'dept_admin' and is_committee_admin = false/);
  assert.match(committeeMigration, /COMMITTEE_ADMIN_SINGLE_SPECIALTY_REQUIRED/);
  assert.match(committeeMigration, /auth\.role\(\) is distinct from 'service_role'/);
});

test("SQL/API guardrails: uploader separation, conservative matches, scoped deletion, retry, and honest push outcomes", () => {
  const sql = readFileSync(safetySqlPath, "utf8");
  const cleanup = readFileSync(cleanupRoutePath, "utf8");
  const push = readFileSync(pushRoutePath, "utf8");
  const sw = readFileSync(serviceWorkerPath, "utf8");
  const browser = readFileSync(scriptPath, "utf8");
  const tighterFaceMigration = readFileSync(tighterFaceMigrationPath, "utf8");
  const finalFacePolicyMigration = readFileSync(finalFacePolicyMigrationPath, "utf8");
  assert.match(sql, /create table if not exists public\.graduation_photo_uploaders/);
  assert.match(sql, /graduation_photo_one_active_uploader_per_promotion/);
  assert.match(sql, /can_upload_graduation_photos\(_promotion_id uuid\)/);
  assert.match(sql, /u\.user_id = auth\.uid\(\) and u\.is_active/);
  assert.match(sql, /_expected_count > 500/);
  assert.match(tighterFaceMigration, /'v_best > 0\.75', 'v_best > 0\.65'/);
  assert.match(
    tighterFaceMigration,
    /'v_best <= 0\.60 and \(v_second is null or v_second - v_best >= 0\.03\)', 'v_best <= 0\.50 and \(v_second is null or v_second - v_best >= 0\.06\)'/,
  );
  assert.match(finalFacePolicyMigration, /'v_best > 0\.65', 'v_best > 0\.70'/);
  assert.match(
    finalFacePolicyMigration,
    /'v_best <= 0\.50 and \(v_second is null or v_second - v_best >= 0\.06\)', 'v_best <= 0\.62'/,
  );
  assert.match(finalFacePolicyMigration, /FACE_MATCH_POLICY_REWRITE_FAILED/);
  assert.match(finalFacePolicyMigration, /status = 'confirmed'\s+where status = 'review' and distance <= 0\.62/);
  assert.match(finalFacePolicyMigration, /match_state = 'confirmed'\s+where match_state = 'review' and distance <= 0\.62/);
  assert.match(finalFacePolicyMigration, /when exists .*status = 'review'.*then 'needs_review'/s);
  assert.match(
    sql,
    /if not exists\(select 1 from public\.promotions p where p\.id=_promotion_id and p\.graduation_photos_enabled\)/,
  );
  assert.match(sql, /v_batch\.status = 'complete'/);
  assert.match(sql, /p\.status='unmatched'/);
  assert.match(sql, /m\.status in \('confirmed','review'\)/);
  assert.match(sql, /d\.match_state in \('confirmed','review'\)/);
  assert.match(
    sql,
    /processing' and p\.cloudinary_deletion_updated_at < now\(\) - interval '15 minutes'/,
  );
  assert.match(sql, /for update skip locked/);
  assert.match(sql, /get_graduation_photo_deletion_state/);
  assert.match(sql, /_batch_id is not null/);
  const deliveryFunction = sql.slice(
    sql.indexOf("create or replace function public.get_graduation_photo_delivery_targets"),
    sql.indexOf("create or replace function public.claim_graduation_photo_deletions"),
  );
  assert.match(deliveryFunction, /graduation_photos_enabled/);
  assert.match(cleanup, /cloudinary\.uploader\.destroy\(item\.public_id/);
  assert.match(cleanup, /type: "authenticated"/);
  assert.match(cleanup, /invalidate: true/);
  assert.match(cleanup, /finish_graduation_photo_deletion/);
  assert.match(cleanup, /get_graduation_photo_deletion_state/);
  assert.match(browser, /list_graduation_photo_uploaders/);
  assert.match(browser, /assign_graduation_photo_uploader/);
  assert.match(browser, /remove_graduation_photo_uploader/);
  assert.match(browser, /if \(!canReview\) return/);
  assert.match(push, /delivery: "no_subscription"/);
  assert.match(push, /"expired_subscription"/);
  assert.match(push, /"partial"/);
  assert.match(push, /"failed"/);
  assert.match(push, /"duplicate"/);
  assert.match(push, /recentSubmitted\.get\(pending\.id\)/);
  assert.match(push, /recentSubmitted\.delete\(pending\.id\)/);
  assert.match(browser, /تُحفظ إشعارات صورك داخل مساحة الخريج/);
  assert.match(sw, /renotify: false/);
});
