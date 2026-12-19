// Developer: Mohamed Dah Agove
// خادم ملفات ثابتة صغير (بلا اعتماديات) يخدم مجلد public على المنفذ 4173 — يستعمله Playwright تلقائياً.
import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)), "public");
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".webmanifest": "application/manifest+json",
};

http
  .createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://127.0.0.1:4173");
      let pathname = decodeURIComponent(url.pathname);
      if (pathname.endsWith("/")) pathname += "index.html";
      const filePath = resolve(ROOT, `.${pathname}`);
      const relativePath = relative(ROOT, filePath);
      if (
        relativePath === ".." ||
        relativePath.startsWith(`..${sep}`) ||
        isAbsolute(relativePath)
      ) {
        res.writeHead(403);
        res.end("forbidden");
        return;
      }
      const file = await readFile(filePath);
      res.writeHead(200, {
        "content-type": TYPES[extname(filePath)] || "application/octet-stream",
        "cache-control": "no-store",
      });
      res.end(file);
    } catch {
      res.writeHead(404);
      res.end("not found");
    }
  })
  .listen(4173, "127.0.0.1", () => console.log("e2e server on http://127.0.0.1:4173"));
