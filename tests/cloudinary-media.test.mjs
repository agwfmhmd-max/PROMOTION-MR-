import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { createRequire } from "node:module";
import ts from "typescript";
import { webcrypto } from "node:crypto";
import { TextEncoder } from "node:util";
import { fileURLToPath } from "node:url";
import path from "node:path";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);

function loadMediaModule() {
  const source = ts.transpileModule(readFileSync("src/lib/cloudinary-media.ts"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  const context = {
    exports,
    require: (id) => {
      if (id === "@/lib/cloudinary-graduation")
        return {
          graduationCloudinaryConfig: () => null,
          signGraduationCloudinaryParams: async () => "test-signature",
        };
      throw new Error(`Unexpected import: ${id}`);
    },
    crypto: webcrypto,
    TextEncoder,
    btoa,
    Date,
    URLSearchParams,
    fetch,
    Uint8Array,
    String,
    Number,
    Math,
    Object,
    RegExp,
    Error,
  };
  vm.runInNewContext(source, context, { filename: "cloudinary-media.ts" });
  return exports;
}

function readFileSync(relativePath) {
  return require("node:fs").readFileSync(path.join(projectRoot, relativePath), "utf8");
}

function loadBrowserHelper(fetchMock) {
  const window = {};
  const source = require("node:fs").readFileSync(
    path.join(projectRoot, "public/site/cloudinary-media.js"),
    "utf8",
  );
  vm.runInNewContext(source, {
    window,
    fetch: fetchMock,
    File,
    FormData,
    URL,
    Blob,
    JSON,
    Map,
    String,
    Error,
    console,
  });
  return window.PromoCloudinaryMedia;
}

test("Cloudinary private references are parsed strictly and keep resource/delivery metadata", () => {
  const media = loadMediaModule();
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(
        media.parseCloudinaryMediaReference(
          "cloudinary:authenticated:image:private_assets/student-photos/01234567-89ab-cdef-0123-456789abcdef/asset_1.webp",
        ),
      ),
    ),
    {
      deliveryType: "authenticated",
      resourceType: "image",
      publicId: "private_assets/student-photos/01234567-89ab-cdef-0123-456789abcdef/asset_1",
      format: "webp",
    },
  );
  assert.equal(
    media.parseCloudinaryMediaReference(
      "cloudinary:authenticated:raw:private_assets/payment-proofs/p/asset.pdf",
    )?.resourceType,
    "raw",
  );
  for (const invalid of [
    "cloudinary:authenticated:image:private_assets/a/../secret.jpg",
    "cloudinary:authenticated:image:private_assets/a/asset.svg",
    "cloudinary:upload:image:public_assets/a/asset.jpg?token=1",
    "https://res.cloudinary.com/demo/image/upload/private_assets/a.jpg",
    null,
  ])
    assert.equal(media.parseCloudinaryMediaReference(invalid), null, String(invalid));
});

test("Cloudinary media MIME mapping and public URL validation are constrained", () => {
  const media = loadMediaModule();
  assert.equal(media.cloudinaryMediaFormatForMime("image/jpeg"), "jpg");
  assert.equal(media.cloudinaryMediaFormatForMime("application/pdf"), "pdf");
  assert.equal(media.cloudinaryMediaFormatForMime("image/svg+xml"), null);
  assert.throws(
    () =>
      media.makeCloudinaryMediaReference(
        "authenticated",
        "image",
        "private_assets/../escape",
        "jpg",
      ),
    /INVALID_CLOUDINARY_MEDIA_REFERENCE/,
  );
  assert.equal(
    media.cloudinaryMediaPublicUrl(
      "demo-cloud",
      "image",
      "public_assets/testimonial/asset_1",
      "png",
    ),
    "https://res.cloudinary.com/demo-cloud/image/upload/public_assets/testimonial/asset_1.png",
  );
  assert.throws(
    () =>
      media.cloudinaryMediaPublicUrl(
        "demo-cloud",
        "image",
        "public_assets/testimonial/asset?x=1",
        "png",
      ),
    /INVALID_CLOUDINARY_PUBLIC_URL/,
  );
});

test("browser helper uploads with bearer auth, preserves pending cleanup capability, and keeps legacy paths unclassified", async () => {
  const calls = [];
  const fetchMock = async (url, options) => {
    calls.push({ url, options });
    return new Response(
      JSON.stringify({
        ok: true,
        reference:
          "cloudinary:authenticated:image:private_assets/memories/promo/account/asset_1.jpg",
        public_id: "private_assets/memories/promo/account/asset_1",
        resource_type: "image",
        delivery_type: "authenticated",
        cleanup_token: "token-value",
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  const helper = loadBrowserHelper(fetchMock);
  const uploaded = await helper.upload({
    token: "session-token",
    category: "memory",
    promotionId: "promo-id",
    file: new File(["img"], "memory.jpg", { type: "image/jpeg" }),
  });
  assert.equal(
    uploaded.reference,
    "cloudinary:authenticated:image:private_assets/memories/promo/account/asset_1.jpg",
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/public/media/upload");
  assert.equal(calls[0].options.headers.Authorization, "Bearer session-token");
  assert.equal(calls[0].options.body.get("category"), "memory");
  assert.equal(helper.isPrivateReference(uploaded.reference), true);
  assert.equal(helper.isPrivateReference("financial-reports/promo/report/invoice.jpg"), false);
  assert.equal(
    helper.isPrivateReference(
      "https://res.cloudinary.com/demo/image/upload/public_assets/logo.png",
    ),
    false,
  );
});

test("browser helper cleanup consumes the temporary capability and object URL sends authenticated reference", async () => {
  const calls = [];
  const fetchMock = async (url, options) => {
    calls.push({ url, options });
    if (url === "/api/public/media/upload")
      return new Response(
        JSON.stringify({
          ok: true,
          reference:
            "cloudinary:authenticated:image:private_assets/memories/promo/account/asset_2.jpg",
          public_id: "private_assets/memories/promo/account/asset_2",
          resource_type: "image",
          delivery_type: "authenticated",
          cleanup_token: "signed-cleanup-token",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    if (url === "/api/public/media/cleanup")
      return new Response(JSON.stringify({ ok: true, deleted: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    if (url === "/api/public/media/asset")
      return new Response(new Blob(["image-bytes"], { type: "image/jpeg" }), { status: 200 });
    throw new Error(`Unexpected URL ${url}`);
  };
  const helper = loadBrowserHelper(fetchMock);
  const reference =
    "cloudinary:authenticated:image:private_assets/memories/promo/account/asset_2.jpg";
  await helper.upload({
    token: "session-token",
    category: "memory",
    promotionId: "promo-id",
    file: new File(["img"], "memory.jpg", { type: "image/jpeg" }),
  });
  assert.equal(await helper.cleanup({ token: "session-token", reference }), true);
  assert.equal(calls[1].options.headers.Authorization, "Bearer session-token");
  assert.equal(JSON.parse(calls[1].options.body).cleanup_token, "signed-cleanup-token");
  const blobUrl = await helper.objectUrl({
    token: "session-token",
    reference,
    promotionId: "promo-id",
  });
  assert.match(blobUrl, /^blob:/);
  assert.equal(calls[2].url, "/api/public/media/asset");
  assert.equal(JSON.parse(calls[2].options.body).promotion_id, "promo-id");
  assert.equal(calls[2].options.cache, "no-store");
});

test("server media endpoints enforce authorization and preserve legacy Supabase read paths", () => {
  const upload = readFileSync("src/routes/api/public/media/upload.ts");
  const asset = readFileSync("src/routes/api/public/media/asset.ts");
  const cleanup = readFileSync("src/routes/api/public/media/cleanup.ts");
  const graduate = readFileSync("public/site/graduate-features.js");
  const central = readFileSync("public/site/index.html");

  assert.match(upload, /authenticateCaller\(request\)/);
  assert.match(upload, /detectedMime\(bytes\)/);
  assert.match(upload, /allowedToUpload\(/);
  assert.match(upload, /CLOUDINARY_UPLOAD_FAILED/);
  assert.match(asset, /authenticateCaller\(request\)/);
  assert.match(asset, /mediaSelect<\{ id: string \}>/);
  assert.match(asset, /\[field\]: `eq\.\$\{reference\}`/);
  assert.match(asset, /MEDIA_ACCESS_FORBIDDEN/);
  assert.match(asset, /cache-control": "no-store, private, max-age=0"/);
  assert.match(cleanup, /verifyCloudinaryMediaCleanupToken\(/);
  assert.match(graduate, /storage\.from\("graduate-private"\)\.createSignedUrl/);
  assert.match(central, /db\.storage\.from\(PHOTO_BUCKET\)\.createSignedUrl/);
  assert.match(central, /db\.storage\.from\(PHOTO_BUCKET\)\.createSignedUrls/);
});
