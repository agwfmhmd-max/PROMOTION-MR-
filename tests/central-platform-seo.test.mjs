// Developer: Mohamed Dah Agove
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const handler = require("../central-platform/api/seo.js");

test("Vercel SEO function loads as CommonJS and returns the public promotions sitemap", async () => {
  assert.equal(typeof handler, "function");
  assert.equal(handler.default, handler);

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    assert.match(String(url), /\/rest\/v1\/rpc\/get_public_promotions$/);
    assert.equal(init?.method, "POST");
    return new Response(
      JSON.stringify([
        { promo_slug: "iscae-promo-18" },
        { promo_slug: "ens-hg-promo-2" },
      ]),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  try {
    const headers = {};
    const res = {
      statusCode: 0,
      setHeader(name, value) { headers[name.toLowerCase()] = value; },
      end(body) { this.body = String(body); },
    };

    await handler({ query: { kind: "sitemap" } }, res);

    assert.equal(res.statusCode, 200);
    assert.equal(headers["content-type"], "application/xml; charset=utf-8");
    assert.match(headers["cache-control"], /s-maxage=900/);
    assert.ok(res.body.includes("<loc>https://www.promomr.com/</loc>"));
    assert.match(res.body, /<loc>https:\/\/www\.promomr\.com\/promo\/iscae-18<\/loc>/);
    assert.match(res.body, /<loc>https:\/\/www\.promomr\.com\/promo\/ens-hg-2<\/loc>/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
