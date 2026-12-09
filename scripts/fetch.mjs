// Fetches the publicly shared Outline collection and saves it to .cache/.
//
// Security model: this uses Outline's *public share* endpoints, which need no
// login and no API key. The build can only ever see what Outline already
// publishes to the internet through the share link, so a mistake here cannot
// leak private pages.
//
// Failure rules:
//   - Share revoked (shares.info answers 404 not_found or 403 authorization_error): write a "withdrawn"
//     state and exit 0. The build then makes a holding site, and the workflow
//     deploys it and fails the run afterwards so that someone is told.
//   - Any other error (5xx, network, bad data): exit non-zero. Nothing is
//     deployed and the last good site stays up.

import { createHash } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import path from "node:path";
import { loadConfig, ROOT, setOutput, summary } from "./lib/config.mjs";

const CACHE = path.join(ROOT, ".cache");
const MEDIA = path.join(CACHE, "media");
const MAX_MEDIA_BYTES = 15 * 1024 * 1024;
const MAX_TOTAL_MEDIA_BYTES = 200 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const CONCURRENCY = 4;
// Test servers run on plain http://127.0.0.1. Never set this in production.
const ALLOW_HTTP = process.env.OUTLINE_ALLOW_HTTP === "1";

const STORAGE_HOST = /(^|\.)(amazonaws\.com|storage\.googleapis\.com|r2\.cloudflarestorage\.com|blob\.core\.windows\.net|digitaloceanspaces\.com|backblazeb2\.com|wasabisys\.com)$/i;
const SIGNING_PARAMS = new Set(["x-amz-signature", "x-goog-signature", "sig", "signature", "expires"]);

const config = loadConfig();
const base = config.outlineBaseUrl.replace(/\/$/, "");

class ApiError extends Error {
  constructor(message, status, errorId = null) {
    super(message);
    this.status = status;
    this.errorId = errorId;
  }
}

// What Outline's loadPublicShare answers when a share is gone: NotFoundError
// (HTTP 404, error "not_found") for a revoked, unpublished, expired or archived
// share or a suspended team, and AuthorizationError (HTTP 403,
// "authorization_error") when sharing has been switched off. Any other 401,
// 403 or 404 (a proxy page, a wrong URL, an auth glitch) is treated as a
// transient failure: no deploy, last good site stays.
export function isWithdrawn(err) {
  return err instanceof ApiError && ((err.status === 404 && err.errorId === "not_found") || (err.status === 403 && err.errorId === "authorization_error"));
}

async function api(method, body, attempt = 1) {
  let res;
  try {
    res = await fetch(`${base}/api/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
  } catch (err) {
    // Network error or timeout: retry like a 5xx.
    if (attempt >= 5) throw new Error(`${method} failed: ${err.cause?.code ?? err.message}`);
    await new Promise((r) => setTimeout(r, 2000 * attempt));
    return api(method, body, attempt + 1);
  }
  if ((res.status === 429 || res.status >= 500) && attempt < 5) {
    await new Promise((r) => setTimeout(r, 2000 * attempt));
    return api(method, body, attempt + 1);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    let errorId = null;
    try {
      errorId = JSON.parse(text).error ?? null;
    } catch {
      // not JSON
    }
    throw new ApiError(`${method} failed: HTTP ${res.status} ${text}`.slice(0, 500), res.status, errorId);
  }
  const json = await res.json();
  if (!json.data) throw new ApiError(`${method}: response had no data`, 200);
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

// ---------------------------------------------------------------- media

// Identifies a file by its first bytes. The Content-Type header is ignored:
// the server (or an attacker behind a redirect) can say anything. SVG is
// deliberately not recognised, because it can carry script.
export function sniffMedia(buf) {
  const starts = (...bytes) => bytes.every((b, i) => buf[i] === b);
  const ascii = (from, text) => buf.length >= from + text.length && buf.toString("latin1", from, from + text.length) === text;
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "png";
  if (starts(0xff, 0xd8, 0xff)) return "jpg";
  if (ascii(0, "GIF87a") || ascii(0, "GIF89a")) return "gif";
  if (ascii(0, "RIFF") && ascii(8, "WEBP")) return "webp";
  if (ascii(4, "ftypavif") || ascii(4, "ftypavis")) return "avif";
  if (ascii(0, "%PDF-")) return "pdf";
  if (starts(0x50, 0x4b, 0x03, 0x04)) {
    // Office files are zips. File names appear in the zip headers.
    const names = buf.toString("latin1");
    if (names.includes("word/document.xml")) return "docx";
    if (names.includes("xl/workbook.xml")) return "xlsx";
    if (names.includes("ppt/presentation.xml")) return "pptx";
  }
  return null;
}

class Dropped extends Error {}

const shortUrl = (u) => {
  try {
    const x = new URL(u, base);
    return `${x.origin}${x.pathname}`; // never log the query: it may hold a signature
  } catch {
    return "(unparseable url)";
  }
};

function isPrivateName(host) {
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  return h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal");
}

// Loopback, private, link-local (incl. 169.254.169.254), CGNAT, cloud metadata
// (168.63.129.16), multicast and reserved addresses.
export function isPrivateIp(ip) {
  const v = isIP(ip);
  if (v === 4) {
    const [a, b, c] = ip.split(".").map(Number);
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0 && c === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      ip === "168.63.129.16"
    );
  }
  if (v === 6) {
    const h = ip.toLowerCase();
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(h);
    if (mapped) return isPrivateIp(mapped[1]);
    return h === "::1" || h === "::" || /^f[cd]/.test(h) || /^fe[89ab]/.test(h) || h.startsWith("::ffff:") || h.startsWith("64:ff9b:") || h.startsWith("ff") ||
      // 6to4 and Teredo embed an IPv4 address; refuse them outright.
      h.startsWith("2002:") || /^2001:0*:/.test(h);
  }
  return true;
}

// Resolves the host and refuses it if any address is private. A DNS rebinding
// attack between this check and the fetch is not prevented; the downloads only
// ever save files that pass the magic-byte check, and the runner holds no secrets.
let resolveAll = (host) => lookup(host, { all: true });
// For tests: replace the DNS resolver, e.g. (host) => [{ address: "93.184.216.34" }].
export function setResolver(fn) {
  resolveAll = fn;
}

async function assertPublicHost(host) {
  const h = host.replace(/^\[|\]$/g, "");
  if (isPrivateName(h)) throw new Dropped("private host");
  if (isIP(h)) {
    if (isPrivateIp(h)) throw new Dropped("private address");
    return;
  }
  let addrs;
  try {
    addrs = await resolveAll(h);
  } catch {
    throw new Dropped("dns lookup failed");
  }
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) throw new Dropped("host resolves to a private address");
}

async function checkUrl(url) {
  if (url.protocol !== "https:" && !(ALLOW_HTTP && url.protocol === "http:")) throw new Dropped("not https");
  if (url.username || url.password) throw new Dropped("url has credentials");
  if (!ALLOW_HTTP) await assertPublicHost(url.hostname);
}

// Follows redirects by hand: at most MAX_REDIRECTS, each target must pass checkUrl.
async function getWithRedirects(startUrl) {
  let url = startUrl;
  for (let hops = 0; ; hops++) {
    await checkUrl(url);
    const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(60_000), headers: { accept: "*/*" } });
    const location = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && location) {
      await res.body?.cancel().catch(() => {});
      if (hops >= MAX_REDIRECTS) throw new Dropped(`more than ${MAX_REDIRECTS} redirects`);
      try {
        url = new URL(location, url);
      } catch {
        throw new Dropped("bad redirect target");
      }
      continue;
    }
    return res;
  }
}

const budget = { used: 0 };

// Reads the body as a stream and stops as soon as a cap is passed.
async function readCapped(res) {
  const declared = Number(res.headers.get("content-length"));
  if (declared > MAX_MEDIA_BYTES) throw new Dropped(`too large (${declared} bytes declared)`);
  if (!res.body) throw new Dropped("empty response");
  const chunks = [];
  let got = 0;
  const reader = res.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (got + value.length > MAX_MEDIA_BYTES) throw new Dropped(`too large (over ${MAX_MEDIA_BYTES} bytes)`);
      if (budget.used + value.length > MAX_TOTAL_MEDIA_BYTES) throw new Dropped("total media cap reached");
      got += value.length;
      budget.used += value.length;
      chunks.push(value);
    }
  } catch (err) {
    budget.used -= got;
    await reader.cancel().catch(() => {});
    throw err;
  }
  return { buf: Buffer.concat(chunks), got };
}

const dropped = []; // { where, url, reason }
const mediaCache = new Map();
const savedNames = new Set();

// Downloads attachments and images so the site never hot-links Outline's
// short-lived signed URLs. Resolves to a local file name, or null if dropped.
async function downloadMedia(rawUrl, where) {
  let url;
  try {
    url = new URL(rawUrl, base);
  } catch {
    dropped.push({ where, url: "(unparseable url)", reason: "bad url" });
    return null;
  }
  const key = url.href;
  if (mediaCache.has(key)) return mediaCache.get(key);
  const promise = (async () => {
    try {
      const res = await getWithRedirects(url);
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new Dropped(`${res.status}`);
      }
      const { buf, got } = await readCapped(res);
      const ext = sniffMedia(buf);
      if (!ext) {
        budget.used -= got;
        throw new Dropped(`type not allowed (${(res.headers.get("content-type") ?? "none").split(";")[0].trim()})`);
      }
      const name = `${createHash("sha256").update(buf).digest("hex").slice(0, 20)}.${ext}`;
      if (savedNames.has(name)) budget.used -= got;
      else {
        savedNames.add(name);
        await writeFile(path.join(MEDIA, name), buf);
      }
      return name;
    } catch (err) {
      const reason = err instanceof Dropped ? err.message : `failed: ${err.message}`;
      dropped.push({ where, url: shortUrl(url), reason });
      console.warn(`  ! media ${reason}: ${shortUrl(url)}`);
      return null;
    }
  })();
  mediaCache.set(key, promise);
  return promise;
}

// True for Outline's own attachment endpoints, and for signed links to the
// Outline host or to object storage (these expire, so must be downloaded).
export function isAttachmentUrl(raw) {
  let u;
  try {
    u = new URL(raw, base);
  } catch {
    return false;
  }
  if (/^\/api\/(files\.get|attachments\.redirect)$/.test(u.pathname)) return true;
  const hostOk = u.host === new URL(base).host || STORAGE_HOST.test(u.hostname);
  if (!hostOk) return false;
  for (const name of u.searchParams.keys()) if (SIGNING_PARAMS.has(name.toLowerCase())) return true;
  return false;
}

// Splits markdown into code and non-code parts, so links inside code samples
// are left alone.
export function splitCode(markdown) {
  const parts = [];
  // Closed fence, or an unclosed one that runs to the end of the text.
  const fence = /^ {0,3}(`{3,}|~{3,})[^\n]*(?:\n(?:[\s\S]*?\n)??[ ]{0,3}\1[`~]*[ \t]*(?=\n|(?![\s\S]))|[\s\S]*(?![\s\S]))/gm;
  const inline = /(?<!`)(`+)(?!`)(?:[^`\n]|`(?!\1(?!`))|\n(?!\s*\n))+?(?<!`)\1(?!`)/g;
  const pushText = (text) => {
    let last = 0;
    for (const m of text.matchAll(inline)) {
      if (m.index > last) parts.push({ code: false, text: text.slice(last, m.index) });
      parts.push({ code: true, text: m[0] });
      last = m.index + m[0].length;
    }
    if (last < text.length) parts.push({ code: false, text: text.slice(last) });
  };
  let last = 0;
  for (const m of markdown.matchAll(fence)) {
    if (m.index > last) pushText(markdown.slice(last, m.index));
    parts.push({ code: true, text: m[0] });
    last = m.index + m[0].length;
  }
  if (last < markdown.length) pushText(markdown.slice(last));
  return parts;
}

const LINK_RE = /(!?)\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;

// Replaces image and attachment URLs in markdown with local media names.
export async function localiseMedia(markdown, where = "") {
  const parts = splitCode(markdown);
  const found = new Set();
  for (const part of parts) {
    if (part.code) continue;
    for (const m of part.text.matchAll(LINK_RE)) {
      const [, bang, url] = m;
      if (bang || isAttachmentUrl(url)) found.add(url);
    }
  }
  const replacements = new Map();
  await mapLimit([...found], CONCURRENCY, async (url) => {
    replacements.set(url, await downloadMedia(url, where));
  });
  return parts
    .map((part) =>
      part.code
        ? part.text
        : part.text.replace(LINK_RE, (whole, bang, url) => {
            if (!replacements.has(url)) return whole;
            const local = replacements.get(url);
            // Drop failed images; keep a failed attachment's link text as plain text.
            if (!local) return bang ? "" : whole.replace(/^\[([^\]]*)\][\s\S]*$/, "$1");
            return whole.replace(url, `media:${local}`);
          })
    )
    .join("");
}

// ---------------------------------------------------------------- main

// Fetches one share. Returns null if Outline says the share is gone.
async function fetchShare(entry) {
  let share;
  try {
    share = await api("shares.info", { id: entry.id });
  } catch (err) {
    if (!isWithdrawn(err)) throw err;
    // Confirm before dropping a section: ask again after a pause, so one
    // spurious answer from Outline can't take a collection off the site.
    const pause = Number(process.env.WITHDRAW_CONFIRM_MS ?? (process.env.OUTLINE_ALLOW_HTTP === "1" ? 0 : 5000));
    await new Promise((r) => setTimeout(r, pause));
    try {
      share = await api("shares.info", { id: entry.id });
    } catch (again) {
      if (!isWithdrawn(again)) throw again;
      console.warn(`  ! share ${entry.id} is withdrawn (HTTP ${again.status}, confirmed twice)`);
      return { withdrawn: true, id: entry.id, reason: `HTTP ${again.status}` };
    }
  }
  if (!share.sharedTree || !share.collection) throw new Error(`Share ${entry.id} is not a collection share with a document tree.`);
  const nodes = flatten(share.sharedTree.children);
  console.log(`  ${share.collection.name}: ${nodes.length} documents`);
  const documents = await mapLimit(nodes, CONCURRENCY, async (node) => {
    const doc = await api("documents.info", { id: node.id, shareId: entry.id });
    const title = doc.title || node.title || "Untitled";
    return {
      id: node.id,
      shareId: entry.id,
      parentId: node.parentId,
      urlId: doc.urlId ?? urlIdFromUrl(node.url),
      title,
      updatedAt: doc.updatedAt ?? null,
      text: await localiseMedia(doc.text ?? "", `${share.collection.name} / ${title}`),
    };
  });
  const description = share.collection.description
    ? await localiseMedia(share.collection.description, `${share.collection.name} description`)
    : "";
  return {
    section: {
      id: entry.id,
      slug: entry.slug ?? null,
      name: share.collection.name || "Untitled",
      description,
      urlId: share.collection.urlId ?? null,
    },
    order: nodes.map((n) => n.id),
    documents,
  };
}

async function main() {
  const ids = config.shares.map((x) => x.id);
  if (!ids.length || ids.some((id) => id.startsWith("REPLACE"))) {
    throw new Error("No shareId set. Set OUTLINE_SHARE_ID or shares in site.config.json.");
  }
  if (ids.some((id) => !/^[A-Za-z0-9_-]{1,80}$/.test(id))) throw new Error("shareId has unexpected characters.");
  if (new Set(ids).size !== ids.length) throw new Error("Duplicate share ids in config.");
  if (config.shares.some((x) => x.slug !== undefined && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(x.slug))) throw new Error("Share slugs must be lower-case words joined by hyphens.");
  if (!/^https:\/\//.test(base) && !ALLOW_HTTP) throw new Error("outlineBaseUrl must be https.");
  console.log(`Fetching ${ids.length} share(s) from ${base}`);
  await rm(CACHE, { recursive: true, force: true });
  await mkdir(MEDIA, { recursive: true });

  // Sequential per share (documents within a share run in parallel). Any error
  // other than "share is gone" stops the run before anything is written.
  const results = [];
  for (const entry of config.shares) results.push(await fetchShare(entry));
  const live = results.filter((r) => !r.withdrawn);
  const gone = results.filter((r) => r.withdrawn).map((r) => ({ id: r.id, reason: r.reason }));

  if (!live.length) {
    // Every share is gone: fail closed. Publish a holding page, not stale content.
    console.error("::error::Every Outline share is withdrawn. Building the holding site.");
    await writeFile(
      path.join(CACHE, "content.json"),
      JSON.stringify({ withdrawn: true, fetchedAt: new Date().toISOString(), shares: gone, reason: gone[0]?.reason }, null, 2)
    );
    setOutput("withdrawn", "true");
    summary("### Content withdrawn\nOutline no longer serves any of the shares. A holding site will be deployed and this run will fail.");
    return;
  }
  setOutput("withdrawn", "false");
  if (gone.length) {
    console.error(`::warning::${gone.length} share(s) withdrawn and dropped: ${gone.map((g) => g.id).join(", ")}`);
    summary(`### Shares dropped\n${gone.map((g) => `- ${g.id} (${g.reason})`).join("\n")}`);
  }

  const documents = live.flatMap((r) => r.documents);
  const content = {
    version: 2,
    fetchedAt: new Date().toISOString(),
    sections: live.map((r) => r.section),
    withdrawnShares: gone,
    order: live.flatMap((r) => r.order),
    documents,
  };

  if (documents.length < config.minPages) {
    throw new Error(`Only ${documents.length} documents fetched; minimum is ${config.minPages}. Not publishing.`);
  }

  await writeFile(path.join(CACHE, "content.json"), JSON.stringify(content, null, 2));
  await writeFile(path.join(CACHE, "media-report.json"), JSON.stringify({ saved: savedNames.size, bytes: budget.used, dropped }, null, 2));
  console.log(`  saved ${documents.length} documents and ${savedNames.size} media files (${(budget.used / 1048576).toFixed(1)} MB)`);
  if (dropped.length) {
    console.warn(`  ${dropped.length} media item(s) dropped:`);
    for (const d of dropped) console.warn(`    - [${d.where}] ${d.url}: ${d.reason}`);
    summary(
      `### Media dropped (${dropped.length})\n\n| Page | URL | Reason |\n|---|---|---|\n${dropped
        .map((d) => `| ${d.where.replace(/\|/g, "/")} | ${d.url} | ${d.reason.replace(/\|/g, "/")} |`)
        .join("\n")}`
    );
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(`FETCH FAILED: ${err.message}`);
    process.exit(1);
  });
}
