// Fetches the publicly shared Outline collection and saves it to .cache/.
//
// Security model: this uses Outline's *public share* endpoints, which need no
// login and no API key. The build can only ever see what Outline already
// publishes to the internet through the share link, so a mistake here cannot
// leak private pages.
//
// Any failure stops the run with a non-zero exit, so a broken fetch never
// replaces the live site with a partial one.

import { createHash } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { loadConfig, ROOT } from "./lib/config.mjs";

const CACHE = path.join(ROOT, ".cache");
const MEDIA = path.join(CACHE, "media");
const MAX_MEDIA_BYTES = 15 * 1024 * 1024;
const CONCURRENCY = 4;
const ALLOWED_MEDIA = new Map([
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["image/gif", "gif"],
  ["image/webp", "webp"],
  ["image/avif", "avif"],
  ["application/pdf", "pdf"],
  ["text/csv", "csv"],
  ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "docx"],
  ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "xlsx"],
  ["application/vnd.openxmlformats-officedocument.presentationml.presentation", "pptx"],
]);
// SVG is deliberately excluded: it can carry script.

const config = loadConfig();
const base = config.outlineBaseUrl.replace(/\/$/, "");

async function api(method, body, attempt = 1) {
  const res = await fetch(`${base}/api/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  if ((res.status === 429 || res.status >= 500) && attempt < 5) {
    await new Promise((r) => setTimeout(r, 2000 * attempt));
    return api(method, body, attempt + 1);
  }
  if (!res.ok) {
    throw new Error(`${method} failed: HTTP ${res.status} ${await res.text().catch(() => "")}`.slice(0, 500));
  }
  const json = await res.json();
  if (!json.data) throw new Error(`${method}: response had no data`);
  return json.data;
}

// Outline document URLs end in "-<urlId>" (10 alphanumerics).
export function urlIdFromUrl(url) {
  const m = /([A-Za-z0-9]{10})(?:[/?#]|$)/.exec(String(url).split("/doc/")[1] ?? "");
  return m ? m[1] : null;
}

function flatten(nodes, parentId = null, out = []) {
  for (const node of nodes ?? []) {
    out.push({ id: node.id, title: node.title, url: node.url, parentId });
    flatten(node.children, node.id, out);
  }
  return out;
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}

// Downloads attachments and images so the site never hot-links Outline's
// short-lived signed URLs. Anything that is not an allowed type is dropped.
const mediaCache = new Map();
async function downloadMedia(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl, base);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && process.env.OUTLINE_ALLOW_HTTP === "1")) {
    return null;
  }
  const key = url.href;
  if (mediaCache.has(key)) return mediaCache.get(key);
  const promise = (async () => {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      if (!res.ok) {
        console.warn(`  ! media ${res.status}: ${url.pathname}`);
        return null;
      }
      const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
      const ext = ALLOWED_MEDIA.get(type);
      if (!ext) {
        console.warn(`  ! media type not allowed (${type || "none"}): ${url.pathname}`);
        return null;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_MEDIA_BYTES) {
        console.warn(`  ! media too large (${buf.length} bytes): ${url.pathname}`);
        return null;
      }
      const name = `${createHash("sha256").update(buf).digest("hex").slice(0, 20)}.${ext}`;
      await writeFile(path.join(MEDIA, name), buf);
      return name;
    } catch (err) {
      console.warn(`  ! media failed: ${url.pathname} (${err.message})`);
      return null;
    }
  })();
  mediaCache.set(key, promise);
  return promise;
}

const isAttachmentUrl = (u) => /\/api\/(files\.get|attachments\.redirect)\b/.test(u);

// Replaces image and attachment URLs in markdown with local media names.
async function localiseMedia(markdown) {
  const found = new Set();
  // ![alt](url "title") and [text](url) where url is an Outline attachment
  const re = /(!?)\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;
  for (const m of markdown.matchAll(re)) {
    const [, bang, url] = m;
    if (bang || isAttachmentUrl(url)) found.add(url);
  }
  const replacements = new Map();
  await mapLimit([...found], CONCURRENCY, async (url) => {
    replacements.set(url, await downloadMedia(url));
  });
  return markdown.replace(re, (whole, bang, url) => {
    if (!replacements.has(url)) return whole;
    const local = replacements.get(url);
    // Drop failed images; keep a failed attachment's link text as plain text.
    if (!local) return bang ? "" : whole.replace(/^\[([^\]]*)\][\s\S]*$/, "$1");
    return whole.replace(url, `media:${local}`);
  });
}

async function main() {
  if (!config.shareId || config.shareId.startsWith("REPLACE")) {
    throw new Error("No shareId set. Set OUTLINE_SHARE_ID or shareId in site.config.json.");
  }
  console.log(`Fetching share ${config.shareId} from ${base}`);
  await rm(CACHE, { recursive: true, force: true });
  await mkdir(MEDIA, { recursive: true });

  const share = await api("shares.info", { id: config.shareId });
  if (!share.sharedTree) throw new Error("Share has no document tree. Is it a collection share with child documents?");

  // A collection share's tree root is the collection itself; a document share's
  // root is a document that should also be published.
  const isCollection = !!share.collection && !share.document;
  const roots = isCollection ? share.sharedTree.children : [share.sharedTree];
  const nodes = flatten(roots);
  console.log(`  ${nodes.length} documents in share`);

  const documents = await mapLimit(nodes, CONCURRENCY, async (node) => {
    const doc = await api("documents.info", { id: node.id, shareId: config.shareId });
    const text = await localiseMedia(doc.text ?? "");
    return {
      id: node.id,
      parentId: node.parentId,
      urlId: doc.urlId ?? urlIdFromUrl(node.url),
      title: doc.title || node.title || "Untitled",
      updatedAt: doc.updatedAt ?? null,
      text,
    };
  });

  const collectionDescription = share.collection?.description
    ? await localiseMedia(share.collection.description)
    : "";

  const content = {
    fetchedAt: new Date().toISOString(),
    shareId: config.shareId,
    collection: share.collection
      ? { name: share.collection.name, description: collectionDescription, urlId: share.collection.urlId ?? null }
      : null,
    order: nodes.map((n) => n.id),
    documents,
  };

  if (documents.length < config.minPages) {
    throw new Error(`Only ${documents.length} documents fetched; minimum is ${config.minPages}. Not publishing.`);
  }

  await writeFile(path.join(CACHE, "content.json"), JSON.stringify(content, null, 2));
  console.log(`  saved ${documents.length} documents and ${[...mediaCache.keys()].length} media references`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(`FETCH FAILED: ${err.message}`);
    process.exit(1);
  });
}
