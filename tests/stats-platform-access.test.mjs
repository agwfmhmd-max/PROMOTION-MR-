// Developer: Mohamed Dah Agove
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const html = readFileSync("public/site/index.html", "utf8");
const migration = readFileSync(
  "supabase/migrations/20261217120000_visit_stats_platform_admin_only.sql",
  "utf8",
);

test("visit statistics are only exposed in the platform admin navigation and renderer", () => {
  assert.match(html, /if \(isPlatform\(\)\) list\.push\(\{ k: "stats", n: t\("nav_stats"\) \}\)/);
  assert.match(
    html,
    /if \(!isPlatform\(\)\) \{ state\.tab = "overview"; renderOverview\(panel\); return; \}/,
  );
});

test("visit-stat RPC definitions deny non-platform callers and anonymous execution", () => {
  assert.equal((migration.match(/if not public\.is_platform_admin\(\) then raise exception 'forbidden'; end if;/g) || []).length, 2);
  assert.match(
    migration,
    /revoke execute on function public\.get_visit_stats\(timestamptz, timestamptz, text, text, uuid\) from public, anon;/,
  );
  assert.match(
    migration,
    /revoke execute on function public\.get_visit_totals\(timestamptz, timestamptz, uuid\) from public, anon;/,
  );
  assert.match(migration, /using \(public\.is_platform_admin\(\)\)/);
});
