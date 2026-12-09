// Serves dist/ on 127.0.0.1 for local preview. No dependencies.
// Usage: npm run preview   (PORT=4173 by default; BASE_PATH if the build used one)

import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { ROOT } from "./lib/config.mjs";

const DIST = path.join(ROOT, "dist");
const PORT = Number(process.env.PORT || process.argv[2] || 4173);
const BASE = (process.env.BASE_PATH || "").replace(/\/$/, "");
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".pdf": "application/pdf",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

// Maps a request path to a file inside dist/, or null if it would escape.
export function resolveFile(urlPath) {
  let p;
  try {
    p = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (p.includes("\0") || p.includes("\\")) return null;
  if (BASE && (p === BASE || p.startsWith(`${BASE}/`))) p = p.slice(BASE.length) || "/";
  const file = path.resolve(DIST, `.${path.posix.normalize(`/${p}`)}`);
  return file === DIST || file.startsWith(DIST + path.sep) ? file : null;
}

async function find(file) {
  const s = await stat(file).catch(() => null);
  if (s?.isDirectory()) return find(path.join(file, "index.html"));
  return s?.isFile() ? file : null;
}

const server = http.createServer(async (req, res) => {
  const headers = { "x-content-type-options": "nosniff", "cache-control": "no-store" };
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { ...headers, allow: "GET, HEAD" }).end();
    return;
  }
  const { pathname } = new URL(req.url, "http://localhost");
  const target = resolveFile(pathname);
  let file = target && (await find(target));
  let status = 200;
  if (!file) {
    file = await find(path.join(DIST, "404.html"));
    status = 404;
  }
  if (!file) {
    res.writeHead(404, { ...headers, "content-type": "text/plain" }).end("Not found. Run npm run build first.\n");
    return;
  }
  const body = await readFile(file);
  res.writeHead(status, { ...headers, "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" });
  res.end(req.method === "HEAD" ? undefined : body);
});

if (import.meta.url === `file://${process.argv[1]}`) {
  server.listen(PORT, "127.0.0.1", () => console.log(`Serving dist/ at http://127.0.0.1:${PORT}/`));
}
