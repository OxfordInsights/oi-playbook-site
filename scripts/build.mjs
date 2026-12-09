// Builds the static site in dist/ from .cache/content.json.

import { createHash } from "node:crypto";
import { copyFile, cp, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { loadConfig, ROOT, setOutput, summary } from "./lib/config.mjs";
import { createRenderer, escapeHtml as e, htmlToText, slugify } from "./lib/markdown.mjs";
import { layout } from "./lib/templates.mjs";

const FINAL = path.join(ROOT, "dist");
const DIST = path.join(ROOT, "dist.tmp"); // built here, then renamed, so a crash never leaves a partial dist/
const CACHE = path.join(ROOT, ".cache");
const config = loadConfig();
const basePath = (process.env.BASE_PATH || "").replace(/\/$/, "");
const u = (p) => `${basePath}${p}`;

// Top-level names that no page may take.
const RESERVED = ["search", "media", "assets", "404", "d"];
const MAX_SHRINK = 0.3; // fail if the page count falls by more than this share
const HEARTBEAT_HOURS = 12; // redeploy at least this often, so build-info.json stays fresh
const SAFE_PATH = /^\/(?:[a-z0-9]+(?:-[a-z0-9]+)*\/)*$/;
const SAFE_KEY = /^[A-Za-z0-9_-]{1,64}$/;


// ------------------------------------------------ previous build, redirects

// The previous site is the only memory between builds (nothing is committed).
// Returns { state: "ok", json } | { state: "none" } (404: first deploy) | { state: "unknown" } (error: 5xx, timeout)
// | { state: "skipped" } (not looked up: outside Actions and no PREVIOUS_SITE_URL).
// Only looked up inside GitHub Actions, or when PREVIOUS_SITE_URL is set, so
// local builds and tests never touch the network.
async function fetchPrevious(name) {
  const root = process.env.PREVIOUS_SITE_URL || (process.env.GITHUB_ACTIONS ? config.siteUrl : "");
  if (!root) return { state: "skipped" };
  try {
    const res = await fetch(`${root.replace(/\/$/, "")}/${name}?t=${Date.now()}`, {
      redirect: "follow",
      signal: AbortSignal.timeout(15_000),
      headers: { "cache-control": "no-cache" },
    });
    if (res.status === 404) return { state: "none" };
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return { state: "ok", json: await res.json() };
  } catch (err) {
    console.warn(`  ! could not read previous ${name}: ${err.message}`);
    return { state: "unknown" };
  }
}

export function contentHash(content, commit) {
  return createHash("sha256")
    .update(JSON.stringify({ ...content, fetchedAt: undefined }))
    .update("\n")
    .update(commit ?? "")
    .digest("hex");
}

// Decides whether this build should be deployed.
export function decideDeploy({ prev, hash, force, withdrawn, now = Date.now() }) {
  // The first build after a takedown always deploys. Once the live site is
  // already the holding page, the normal rules apply.
  if (withdrawn && !prev?.withdrawn) return { deploy: true, reason: "content withdrawn" };
  if (force) return { deploy: true, reason: "forced (push or manual run)" };
  if (!prev) return { deploy: true, reason: "no previous build-info" };
  if (prev.contentHash !== hash) return { deploy: true, reason: "content changed" };
  // A builtAt in the future (clock skew, tampering) must not suppress deploys.
  const builtAt = Math.min(Date.parse(prev.builtAt), now);
  if (!(now - builtAt < HEARTBEAT_HOURS * 3600_000)) return { deploy: true, reason: `previous deploy older than ${HEARTBEAT_HOURS}h` };
  return { deploy: false, reason: "content unchanged" };
}

export function checkShrink({ prevPages, pages, allow }) {
  if (!Number.isFinite(prevPages) || prevPages <= 0) return;
  if (pages < prevPages * (1 - MAX_SHRINK)) {
    const msg = `Page count fell from ${prevPages} to ${pages} (more than ${MAX_SHRINK * 100}%).`;
    if (!allow) throw new Error(`${msg} Not deploying. Re-run with ALLOW_SHRINK=1 (workflow input allow_shrink) if this is intended.`);
    console.warn(`  ! ${msg} Allowed by ALLOW_SHRINK.`);
  }
}

const redirectPage = (target) => {
  const abs = config.siteUrl + target.replace(basePath, "");
  return `<!doctype html>
<html lang="en-GB"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'">
<meta name="robots" content="noindex, nofollow">
<title>Redirecting</title>
<link rel="canonical" href="${e(abs)}">
<meta http-equiv="refresh" content="0; url=${e(target)}">
</head><body><p>This page has moved. <a href="${e(target)}">Continue to the new address</a>.</p></body></html>
`;
};

async function writeRedirect(sitePath, target) {
  // sitePath is checked against SAFE_PATH by callers, so it cannot leave dist/.
  const out = path.join(DIST, sitePath, "index.html");
  if (existsSync(out)) return false;
  await mkdir(path.dirname(out), { recursive: true });
  await writeFile(out, redirectPage(target));
  return true;
}

// Old paths that should redirect: paths.json from the last build, plus the
// aliases it carried, for every doc whose path has changed.
function computePaths(tree, prevPaths) {
  const docs = {};
  const current = new Set(tree.flat.map((d) => d.path));
  const prevDocs = prevPaths?.docs && typeof prevPaths.docs === "object" ? prevPaths.docs : {};
  for (const d of tree.flat) {
    const key = d.urlId || d.id;
    if (!SAFE_KEY.test(key)) continue;
    const prev = prevDocs[key];
    const old = [prev?.path, ...(Array.isArray(prev?.aliases) ? prev.aliases : [])]
      .filter((p) => typeof p === "string" && SAFE_PATH.test(p) && !RESERVED.includes(p.split("/")[1]))
      .filter((p) => p !== d.path && !current.has(p));
    docs[key] = { path: d.path, aliases: [...new Set(old)].slice(0, 20) };
  }
  return docs;
}

export function buildTree(content) {
  const byId = new Map(content.documents.map((d) => [d.id, { ...d, children: [] }]));
  const roots = [];
  for (const id of content.order) {
    const doc = byId.get(id);
    if (!doc) continue;
    const parent = doc.parentId && byId.get(doc.parentId);
    (parent ? parent.children : roots).push(doc);
  }
  // Assign unique paths from titles, nested under parents.
  const assign = (docs, prefix, parent) => {
    const used = new Set(RESERVED);
    for (const doc of docs) {
      let slug = slugify(doc.title);
      for (let n = 2; used.has(slug); n++) slug = `${slugify(doc.title)}-${n}`;
      used.add(slug);
      doc.path = `${prefix}${slug}/`;
      doc.parent = parent;
      assign(doc.children, doc.path, doc);
    }
  };
  assign(roots, "/", null);
  const flat = [];
  const walk = (docs) => docs.forEach((d) => (flat.push(d), walk(d.children)));
  walk(roots);
  return { roots, flat, byUrlId: new Map(flat.filter((d) => d.urlId).map((d) => [d.urlId, d])) };
}

function navHtml(roots, current) {
  const ancestors = new Set();
  for (let p = current; p; p = p.parent) ancestors.add(p.id);
  const list = (docs, depth) =>
    `<ul class="nav-list nav-depth-${depth}">${docs
      .map((d) => {
        const isCurrent = current && d.id === current.id;
        const link = `<a href="${e(u(d.path))}"${isCurrent ? ' aria-current="page"' : ""}>${e(d.title)}</a>`;
        if (!d.children.length) return `<li>${link}</li>`;
        // Only the branch the reader is in is expanded, so the menu stays short.
        const open = ancestors.has(d.id);
        return `<li class="has-children${open ? " is-open" : ""}">${link}${open ? list(d.children, depth + 1) : ""}</li>`;
      })
      .join("")}</ul>`;
  return list(roots, 0);
}

function breadcrumbs(doc) {
  const trail = [];
  for (let p = doc.parent; p; p = p.parent) trail.unshift(p);
  if (!trail.length) return "";
  return `<nav class="breadcrumbs" aria-label="Breadcrumb"><ol><li><a href="${e(u("/"))}">Home</a></li>${trail
    .map((p) => `<li><a href="${e(u(p.path))}">${e(p.title)}</a></li>`)
    .join("")}</ol></nav>`;
}

const formatDate = (iso) =>
  iso && !Number.isNaN(new Date(iso).getTime()) ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/London" }) : "";

async function main() {
  const content = JSON.parse(await readFile(path.join(CACHE, "content.json"), "utf8"));
  const commit = process.env.GITHUB_SHA ?? null;
  const hash = contentHash(content, commit);
  const prevInfo = await fetchPrevious("build-info.json");
  const prev = prevInfo.state === "ok" && prevInfo.json && typeof prevInfo.json === "object" ? prevInfo.json : null;
  const force = process.env.FORCE_DEPLOY === "1";
  // If the live site cannot be read (not a 404), history is missing: the shrink
  // guard and redirect aliases would silently be lost. Do not deploy then,
  // unless a person forced the run.
  const unknownPrev = prevInfo.state === "unknown";
  if (unknownPrev) console.warn("  ! previous build-info.json unreadable: not deploying unless forced.");

  await rm(DIST, { recursive: true, force: true });
  await mkdir(DIST, { recursive: true });

  if (content.withdrawn) {
    await buildHolding(content, hash, commit);
    await finish();
    const d = decideDeploy({ prev, hash, force, withdrawn: true });
    setOutput("deploy", d.deploy ? "true" : "false");
    setOutput("withdrawn", "true");
    // Fail the run only on the change to withdrawn, not every hour after.
    setOutput("alert", prev?.withdrawn ? "false" : "true");
    setOutput("pages", "0");
    console.log("Built holding site (content withdrawn).");
    return;
  }

  const tree = buildTree(content);
  if (tree.flat.length < config.minPages) {
    throw new Error(`Only ${tree.flat.length} pages; minimum is ${config.minPages}. Not building.`);
  }
  if (prev && !prev.withdrawn) {
    checkShrink({ prevPages: Number(prev.pages), pages: tree.flat.length, allow: process.env.ALLOW_SHRINK === "1" });
  }
  const prevPathsRes = await fetchPrevious("paths.json");
  const pathDocs = computePaths(tree, prevPathsRes.state === "ok" ? prevPathsRes.json : null);

  const resolveInternal = (href) => {
    // /s/<shareId>/doc/<slug>-<urlId>#anchor  or  /doc/<slug>-<urlId>
    // Links into another share are not ours: send them to Outline itself.
    const share = /^\/s\/([^/?#]+)/.exec(href);
    if (share && share[1] !== config.shareId) return config.outlineBaseUrl.replace(/\/$/, "") + href;
    const m = /^(?:\/s\/[^/]+)?\/doc\/(?:[^#?]*-)?([A-Za-z0-9]{10})(?:[?][^#]*)?(#.*)?$/.exec(href);
    if (m) {
      const target = tree.byUrlId.get(m[1]);
      return target ? u(target.path) + (m[2] ?? "") : null;
    }
    if (/^(?:\/s\/[^/]+)?\/collection\//.test(href)) return u("/");
    if (/^\/s\/[^/]+\/?$/.test(href)) return u("/");
    return null;
  };
  const renderer = createRenderer({ resolveInternal, mediaUrl: (name) => u(`/media/${encodeURIComponent(name)}`) });

  const searchIndex = [];
  const pageCommon = { config, u, basePath };

  // Document pages
  for (const [i, doc] of tree.flat.entries()) {
    const { html, headings } = renderer.render(doc.text);
    const prev = tree.flat[i - 1];
    const next = tree.flat[i + 1];
    const childList = doc.children.length
      ? `<section class="child-pages" aria-labelledby="child-pages-heading"><h2 id="child-pages-heading">In this section</h2><ul>${doc.children
          .map((c) => `<li><a href="${e(u(c.path))}">${e(c.title)}</a></li>`)
          .join("")}</ul></section>`
      : "";
    const toc =
      headings.filter((h) => h.level === 2).length >= 3
        ? `<nav class="toc" aria-labelledby="toc-heading"><h2 id="toc-heading">On this page</h2><ul>${headings
            .filter((h) => h.level === 2)
            .map((h) => `<li><a href="#${e(h.id)}">${e(h.text)}</a></li>`)
            .join("")}</ul></nav>`
        : "";
    const updated = formatDate(doc.updatedAt) ? `<p class="page-meta">Last updated ${e(formatDate(doc.updatedAt))}</p>` : "";
    const editLink = doc.urlId
      ? `<a class="edit-link" href="${e(`${config.outlineBaseUrl}/doc/${doc.urlId}`)}" rel="nofollow">Edit this page in Outline <span class="visually-hidden">(Oxford Insights staff only)</span></a>`
      : "";
    const pager =
      prev || next
        ? `<nav class="pager" aria-label="Previous and next pages">${
            prev ? `<a class="pager-prev" href="${e(u(prev.path))}"><span>Previous</span>${e(prev.title)}</a>` : "<span></span>"
          }${next ? `<a class="pager-next" href="${e(u(next.path))}"><span>Next</span>${e(next.title)}</a>` : ""}</nav>`
        : "";
    const body = `${breadcrumbs(doc)}<article class="prose"><h1>${e(doc.title)}</h1>${updated}${toc}${html}${childList}</article><div class="page-actions">${editLink}</div>${pager}`;
    const text = htmlToText(html);
    const out = path.join(DIST, doc.path, "index.html");
    await mkdir(path.dirname(out), { recursive: true });
    await writeFile(
      out,
      layout({ ...pageCommon, title: doc.title, description: text.slice(0, 155), nav: navHtml(tree.roots, doc), body, canonicalPath: doc.path })
    );
    const section = [];
    for (let p = doc.parent; p; p = p.parent) section.unshift(p.title);
    searchIndex.push({ t: doc.title, u: u(doc.path), s: section.join(" › "), h: headings.map((h) => h.text).join(" · "), x: text.slice(0, 20000) });
  }

  // Home page
  const intro = content.collection?.description ? renderer.render(content.collection.description).html : "";
  const sections = tree.roots
    .map(
      (d) =>
        `<li class="card"><h2><a href="${e(u(d.path))}">${e(d.title)}</a></h2>${
          d.children.length
            ? `<ul>${d.children
                .slice(0, 6)
                .map((c) => `<li><a href="${e(u(c.path))}">${e(c.title)}</a></li>`)
                .join("")}${d.children.length > 6 ? `<li class="more"><a href="${e(u(d.path))}">${d.children.length - 6} more</a></li>` : ""}</ul>`
            : ""
        }</li>`
    )
    .join("");
  await writeFile(
    path.join(DIST, "index.html"),
    layout({
      ...pageCommon,
      title: config.siteTitle,
      isHome: true,
      description: `${config.siteTitle}: how ${config.organisation} works.`,
      nav: navHtml(tree.roots, null),
      body: `<article class="prose home-intro"><h1>${e(content.collection?.name || config.siteTitle)}</h1>${intro}</article><ul class="cards">${sections}</ul>`,
      canonicalPath: "/",
    })
  );

  // Search page (results filled in by search.js)
  await mkdir(path.join(DIST, "search"), { recursive: true });
  await writeFile(
    path.join(DIST, "search", "index.html"),
    layout({
      ...pageCommon,
      title: "Search",
      description: `Search the ${config.siteTitle}.`,
      nav: navHtml(tree.roots, null),
      body: `<article class="prose"><h1>Search</h1><p id="search-status" role="status" aria-live="polite">Type in the search box to find pages.</p><ol id="search-results" class="search-results"></ol><noscript><p>Search needs JavaScript. Use the menu to browse instead.</p></noscript></article>`,
      canonicalPath: "/search/",
      scripts: ["search.js"],
      noindex: true,
    })
  );

  // 404 page (GitHub Pages serves /404.html for missing paths)
  await writeFile(
    path.join(DIST, "404.html"),
    layout({
      ...pageCommon,
      title: "Page not found",
      description: "Page not found.",
      nav: navHtml(tree.roots, null),
      body: `<article class="prose"><h1>Page not found</h1><p>The page may have moved. Try <a href="${e(u("/search/"))}">searching</a> or go to the <a href="${e(u("/"))}">home page</a>.</p></article>`,
      canonicalPath: "/404.html",
      noindex: true,
    })
  );

  // Stable URLs: /d/<urlId>/ always points at the document's current path,
  // and old paths (from the previous paths.json) redirect to the new one.
  let redirects = 0;
  for (const d of tree.flat) {
    if (d.urlId && SAFE_KEY.test(d.urlId) && (await writeRedirect(`/d/${d.urlId}/`, u(d.path)))) redirects++;
  }
  for (const d of tree.flat) {
    const entry = pathDocs[d.urlId || d.id];
    for (const old of entry?.aliases ?? []) if (await writeRedirect(old, u(d.path))) redirects++;
  }
  // Never publish a paths.json that lacks the carried-over history.
  if (prevPathsRes.state === "unknown") {
    if (force) throw new Error("Could not read the live paths.json, so old-path redirects would be lost. Try again shortly.");
  } else {
    await writeFile(path.join(DIST, "paths.json"), JSON.stringify({ version: 1, docs: pathDocs }));
  }

  await copyAssets();
  if (existsSync(path.join(CACHE, "media"))) {
    await mkdir(path.join(DIST, "media"), { recursive: true });
    for (const f of await readdir(path.join(CACHE, "media"))) {
      await copyFile(path.join(CACHE, "media", f), path.join(DIST, "media", f));
    }
  }
  await writeFile(path.join(DIST, "assets", "search-index.json"), JSON.stringify(searchIndex));
  await writeRobots(tree.flat.map((d) => d.path));
  if (prevPathsRes.state === "unknown") console.warn("  ! previous paths.json unreadable: old-path redirects may be lost.");
  const decision = decideDeploy({ prev, hash, force, withdrawn: false });
  if ((unknownPrev || prevPathsRes.state === "unknown") && !force) {
    decision.deploy = false;
    decision.reason = "previous site unreadable";
  }
  await writeBuildInfo({ content, hash, commit, pages: tree.flat.length, withdrawn: false });
  await finish();
  setOutput("deploy", decision.deploy ? "true" : "false");
  setOutput("withdrawn", "false");
  setOutput("alert", "false");
  setOutput("pages", tree.flat.length);
  setOutput("content_hash", hash);
  summary(`### Build\n${tree.flat.length} pages, ${redirects} redirects. Deploy: **${decision.deploy}** (${decision.reason}).`);
  console.log(`Built ${tree.flat.length} pages into dist/ (${redirects} redirects). Deploy: ${decision.deploy} (${decision.reason}).`);
}

async function finish() {
  // Swap with the shortest possible gap, then delete the old copy.
  const old = `${FINAL}.old`;
  await rm(old, { recursive: true, force: true });
  if (existsSync(FINAL)) await rename(FINAL, old);
  await rename(DIST, FINAL);
  await rm(old, { recursive: true, force: true });
}

async function copyAssets() {
  await cp(path.join(ROOT, "src", "assets"), path.join(DIST, "assets"), { recursive: true });
  const fontDir = path.join(ROOT, "node_modules", "@fontsource", "source-sans-3", "files");
  await mkdir(path.join(DIST, "assets", "fonts"), { recursive: true });
  for (const w of ["400", "600", "700"]) {
    for (const s of ["normal", "italic"]) {
      const f = `source-sans-3-latin-${w}-${s}.woff2`;
      await copyFile(path.join(fontDir, f), path.join(DIST, "assets", "fonts", f));
    }
  }
}

async function writeRobots(paths) {
  if (config.allowIndexing) {
    await writeFile(path.join(DIST, "robots.txt"), `User-agent: *\nAllow: /\nSitemap: ${config.siteUrl}/sitemap.xml\n`);
    const urls = ["/", ...paths].map((p) => `<url><loc>${e(config.siteUrl + p)}</loc></url>`).join("");
    await writeFile(path.join(DIST, "sitemap.xml"), `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>\n`);
  } else {
    await writeFile(path.join(DIST, "robots.txt"), "User-agent: *\nDisallow: /\n");
  }
  await writeFile(path.join(DIST, ".nojekyll"), "");
}

async function writeBuildInfo({ content, hash, commit, pages, withdrawn }) {
  await writeFile(
    path.join(DIST, "build-info.json"),
    JSON.stringify({ fetchedAt: content.fetchedAt, builtAt: new Date().toISOString(), pages, commit, contentHash: hash, withdrawn })
  );
}

// Minimal site shown when the Outline share has been revoked: no content,
// no media, no search index.
async function buildHolding(content, hash, commit) {
  const pageCommon = { config, u, basePath };
  const body = `<article class="prose"><h1>The playbook is unavailable</h1><p>The ${e(config.siteTitle)} is not available at the moment. Please check back later.</p></article>`;
  await writeFile(path.join(DIST, "index.html"), layout({ ...pageCommon, title: config.siteTitle, isHome: true, description: "This site is unavailable.", nav: "", body, canonicalPath: "/", noindex: true }));
  await writeFile(
    path.join(DIST, "404.html"),
    layout({ ...pageCommon, title: "Unavailable", description: "This site is unavailable.", nav: "", body, canonicalPath: "/404.html", noindex: true })
  );
  await copyAssets();
  await writeFile(path.join(DIST, "paths.json"), JSON.stringify({ version: 1, docs: {} }));
  await writeFile(path.join(DIST, "robots.txt"), "User-agent: *\nDisallow: /\n");
  await writeFile(path.join(DIST, ".nojekyll"), "");
  await writeBuildInfo({ content, hash, commit, pages: 0, withdrawn: true });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(`BUILD FAILED: ${err.message}`);
    process.exit(1);
  });
}
