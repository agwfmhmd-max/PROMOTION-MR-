// Developer: Mohamed Dah Agove
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const html = readFileSync("central-platform/index.html", "utf8");

test("central platform distinguishes loading, cached, empty, and failed promotion lists", () => {
  assert.match(html, /let items=null;/);
  assert.match(html, /if\(cached&&!items\)\{items=cached\.map/);
  assert.match(html, /if\(!items\)document\.getElementById\("promo-list"\)\.innerHTML=.*dict\[lang\]\.error/);
  assert.match(html, /if\(!items\)\{root\.innerHTML=.*text\.loading/);
  assert.match(html, /if\(!items\.length\)\{root\.innerHTML=.*text\.empty/);
});

test("signed promotion logos are refreshed before their cached URL expires", () => {
  assert.match(html, /data-logo-expires=/);
  assert.match(html, /expires<=Date\.now\(\)\+30000/);
  assert.match(html, /card\.dataset\.logoExpires=String\(logoUrlCache\.get\(card\.dataset\.logoPath\)/);
});
