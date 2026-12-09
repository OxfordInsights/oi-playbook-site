// Builds the static site in dist/ from .cache/content.json.

import { copyFile, cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { loadConfig, ROOT } from "./lib/config.mjs";
import { createRenderer, escapeHtml as e, htmlToText, slugify } from "./lib/markdown.mjs";
import { layout } from "./lib/templates.mjs";

const DIST = path.join(ROOT, "dist");
const CACHE = path.join(ROOT, ".cache");
const config = loadConfig();
const basePath = (process.env.BASE_PATH || "").replace(/\/$/, "");
const u = (p) => `${basePath}${p}`;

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
    const used = new Set(["search", "media", "assets", "404"]);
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
  iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/London" }) : "";

async function main() {
  const content = JSON.parse(await readFile(path.join(CACHE, "content.json"), "utf8"));
  const tree = buildTree(content);
  if (tree.flat.length < config.minPages) {
    throw new Error(`Only ${tree.flat.length} pages; minimum is ${config.minPages}. Not building.`);
  }

  const resolveInternal = (href) => {
    // /s/<shareId>/doc/<slug>-<urlId>#anchor  or  /doc/<slug>-<urlId>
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

  await rm(DIST, { recursive: true, force: true });
  await mkdir(DIST, { recursive: true });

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
    const updated = doc.updatedAt ? `<p class="page-meta">Last updated ${e(formatDate(doc.updatedAt))}</p>` : "";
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

  // Assets
  await cp(path.join(ROOT, "src", "assets"), path.join(DIST, "assets"), { recursive: true });
  const fontDir = path.join(ROOT, "node_modules", "@fontsource", "source-sans-3", "files");
  await mkdir(path.join(DIST, "assets", "fonts"), { recursive: true });
  for (const w of ["400", "600", "700"]) {
    for (const s of ["normal", "italic"]) {
      const f = `source-sans-3-latin-${w}-${s}.woff2`;
      await copyFile(path.join(fontDir, f), path.join(DIST, "assets", "fonts", f));
    }
  }
  if (existsSync(path.join(CACHE, "media"))) {
    await mkdir(path.join(DIST, "media"), { recursive: true });
    for (const f of await readdir(path.join(CACHE, "media"))) {
      await copyFile(path.join(CACHE, "media", f), path.join(DIST, "media", f));
    }
  }
  await writeFile(path.join(DIST, "assets", "search-index.json"), JSON.stringify(searchIndex));

  // Indexing controls, custom domain and build record
  if (config.allowIndexing) {
    await writeFile(path.join(DIST, "robots.txt"), `User-agent: *\nAllow: /\nSitemap: ${config.siteUrl}/sitemap.xml\n`);
    const urls = ["/", ...tree.flat.map((d) => d.path)]
      .map((p) => `<url><loc>${e(config.siteUrl + p)}</loc></url>`)
      .join("");
    await writeFile(path.join(DIST, "sitemap.xml"), `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>\n`);
  } else {
    await writeFile(path.join(DIST, "robots.txt"), "User-agent: *\nDisallow: /\n");
  }
  if (!basePath && /^https:\/\/[^/]+$/.test(config.siteUrl) && !config.siteUrl.endsWith(".github.io")) {
    await writeFile(path.join(DIST, "CNAME"), `${new URL(config.siteUrl).host}\n`);
  }
  await writeFile(path.join(DIST, ".nojekyll"), "");
  await writeFile(
    path.join(DIST, "build-info.json"),
    JSON.stringify({ fetchedAt: content.fetchedAt, builtAt: new Date().toISOString(), pages: tree.flat.length, commit: process.env.GITHUB_SHA ?? null })
  );

  console.log(`Built ${tree.flat.length} pages into dist/`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(`BUILD FAILED: ${err.message}`);
    process.exit(1);
  });
}
