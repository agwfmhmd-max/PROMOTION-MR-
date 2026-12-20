import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const migrationPath = resolve(
  root,
  "supabase/migrations/20261204075500_paid_search_tenant_scope.sql",
);
const sitePath = resolve(root, "public/site/index.html");
const migration = readFileSync(migrationPath, "utf8");
const site = readFileSync(sitePath, "utf8");
const functionStart = migration.indexOf(
  "create or replace function public.search_student(_reg text)",
);
const functionEnd = migration.indexOf("\n$$;", functionStart);
assert.notEqual(functionStart, -1, "search_student migration definition exists");
assert.notEqual(functionEnd, -1, "search_student function body is present");
const searchSql = migration.slice(functionStart, functionEnd);

function maskMatches(registrationNumber, mask) {
  return mask === "A#####" && /^A\d{5}$/.test(registrationNumber);
}

function searchFixture(rows, promotionId, registrationNumber, mask) {
  const query = registrationNumber.trim().toUpperCase();
  return (
    rows
      .filter(
        (row) =>
          row.promotionId === promotionId &&
          row.registrationNumber.trim().toUpperCase() === query &&
          row.paymentOrderIndex !== null &&
          row.requestStatus === "approved" &&
          (row.studentIdLinked || row.graduateRegistrationNumber?.trim().toUpperCase() === query) &&
          maskMatches(query, mask),
      )
      .sort((a, b) => a.paymentOrderIndex - b.paymentOrderIndex || a.id.localeCompare(b.id))[0] ??
    null
  );
}

test("SQL scopes exact lookup to the signed tenant before LIMIT and retains paid/approved guards", () => {
  assert.match(searchSql, /st\.promotion_id\s*=\s*public\.current_promotion_id\(\)/i);
  assert.match(searchSql, /public\.mp_can_read\(st\.promotion_id\)/i);
  assert.ok(
    searchSql.indexOf("st.promotion_id = public.current_promotion_id()") <
      searchSql.toLowerCase().indexOf("order by"),
  );
  assert.match(searchSql, /left\s+join\s+public\.specialties/i);
  assert.match(searchSql, /st\.payment_order_index\s+is\s+not\s+null/i);
  assert.match(searchSql, /r\.status\s*=\s*'approved'/i);
  assert.match(
    searchSql,
    /g\.student_id\s*=\s*st\.id\s+or\s+upper\(btrim\(g\.registration_number\)\)\s*=\s*upper\(btrim\(st\.registration_number\)\)/i,
  );
  assert.match(searchSql, /order by[\s\S]*limit 1/i);
});

test("regression: A21567 in another batch cannot shadow a paid, ranked legacy account in the selected batch", () => {
  const rows = [
    {
      id: "batch-a-student",
      promotionId: "batch-a",
      registrationNumber: "A21567",
      paymentOrderIndex: 1,
      requestStatus: "approved",
      studentIdLinked: true,
      graduateRegistrationNumber: "A21567",
      specialtyId: "spec-a",
    },
    {
      id: "batch-b-student",
      promotionId: "batch-b",
      registrationNumber: "A21567",
      paymentOrderIndex: 8,
      requestStatus: "approved",
      studentIdLinked: false,
      graduateRegistrationNumber: "A21567",
      specialtyId: null,
    },
    {
      id: "batch-b-unpaid",
      promotionId: "batch-b",
      registrationNumber: "A21567",
      paymentOrderIndex: 2,
      requestStatus: "pending",
      studentIdLinked: true,
      graduateRegistrationNumber: "A21567",
      specialtyId: "spec-b",
    },
    {
      id: "batch-b-unranked",
      promotionId: "batch-b",
      registrationNumber: "A21567",
      paymentOrderIndex: null,
      requestStatus: "approved",
      studentIdLinked: true,
      graduateRegistrationNumber: "A21567",
      specialtyId: "spec-b",
    },
    {
      id: "batch-b-unlinked",
      promotionId: "batch-b",
      registrationNumber: "A21567",
      paymentOrderIndex: 3,
      requestStatus: "approved",
      studentIdLinked: false,
      graduateRegistrationNumber: "A99999",
      specialtyId: "spec-b",
    },
  ];

  // The old global ORDER BY/LIMIT then client-side tenant filter selected batch A and lost batch B.
  const oldGlobalFirst = [...rows]
    .filter(
      (row) =>
        row.registrationNumber === "A21567" &&
        row.paymentOrderIndex !== null &&
        row.requestStatus === "approved",
    )
    .sort((a, b) => a.paymentOrderIndex - b.paymentOrderIndex)[0];
  assert.equal(oldGlobalFirst.promotionId, "batch-a");
  assert.equal(oldGlobalFirst.promotionId === "batch-b" ? oldGlobalFirst : null, null);

  const found = searchFixture(rows, "batch-b", "A21567", "A#####");
  assert.equal(found.id, "batch-b-student");
  assert.equal(
    found.specialtyId,
    null,
    "optional specialty metadata must not suppress a paid and ranked result",
  );
  assert.equal(
    searchFixture(rows, "batch-c", "A21567", "A#####"),
    null,
    "the RPC remains tenant-scoped",
  );
});

test("client trusts tenant-scoped RPC results rather than dropping rows absent from a partial roster cache", () => {
  assert.doesNotMatch(
    site,
    /In the warm-launch path, verify RPC rows through the tenant-scoped students table/,
  );
  assert.doesNotMatch(site, /state\.students\.some\(s => \(x\.id/);
  assert.match(site, /\[Search\] search_student RPC failed/);
});

test("search presents a localized rate-limit message when the RPC reports RATE_LIMITED", () => {
  assert.ok(
    site.includes(
      'const limited = /RATE_LIMITED/i.test(String((error && (error.message || error.details || error.hint)) || ""));',
    ),
  );
  assert.match(site, /err_search_rate_limited:\{ar:"[^"]+",fr:"[^"]+"\}/);
  assert.ok(site.includes('t(limited ? "err_search_rate_limited" : "toast_db_error")'));
});

test("student photo preview escapes the URL before inserting it into HTML", () => {
  assert.ok(site.includes('thumb.innerHTML = src ? `<img src="${esc(src)}" alt="" />` :'));
});
