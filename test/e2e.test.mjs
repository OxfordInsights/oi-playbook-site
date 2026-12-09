import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { startMock } from "./mock-outline.mjs";
import { exists, fetchAndBuild, listFiles, makeSandbox, read } from "./helpers.mjs";
import { shareId } from "./fixtures/playbook.mjs";

let mock, sb, res;
const page = (p) => read(sb.dist, p, "index.html");

before(async () => {
  mock = await startMock();
  sb = await makeSandbox();
  res = await fetchAndBuild(sb, mock, shareId);
});
after(async () => {
  await mock.close();
  await sb.cleanup();
});

describe("end to end: playbook fixture", () => {
  test("fetch and build both exit 0", () => {
    assert.equal(res.fetch.code, 0, res.fetch.stderr);
    assert.equal(res.build.code, 0, res.build.stderr);
    assert.match(res.build.stdout, /Built 10 pages/);
  });

  test("uses only the two public endpoints, with shareId and no auth header", () => {
    assert.ok(mock.calls.sharesInfo.length >= 1);
    assert.equal(mock.calls.documentsInfo.length, 10);
    for (const c of mock.calls.documentsInfo) assert.equal(c.shareId, shareId);
  });

  test("every document has a page at a nested, slugified path", async () => {
    const files = await listFiles(sb.dist);
    for (const p of [
      "index.html",
      "sample-playbook/how-we-deliver/index.html",
      "sample-playbook/how-we-deliver/project-lifecycle/index.html",
      "sample-playbook/how-we-deliver/project-lifecycle/kick-off-checklist/index.html",
      "sample-playbook/how-we-deliver/quality-and-review/index.html", // "Quality & review"
      "sample-playbook/our-principles/index.html",
      "sample-playbook/our-principles/working-in-the-open/overview/index.html",
      "sample-playbook/glossary/index.html",
      "search/index.html",
      "404.html",
    ]) {
      assert.ok(files.includes(p), `missing ${p}`);
    }
  });

  test("duplicate sibling titles get distinct paths", async () => {
    const files = await listFiles(sb.dist);
    assert.ok(files.includes("sample-playbook/our-principles/notes/index.html"));
    assert.ok(files.includes("sample-playbook/our-principles/notes-2/index.html"));
    assert.match(await page("sample-playbook/our-principles/notes"), /First notes page/);
    assert.match(await page("sample-playbook/our-principles/notes-2"), /Second page with the same title/);
  });

  test("same title under different parents does not collide", async () => {
    assert.match(await page("sample-playbook/our-principles/working-in-the-open/overview"), /Third level page named Overview/);
  });

  test("home page: site title and intro from config, one card per section, section cards list their pages", async () => {
    const html = await read(sb.dist, "index.html");
    assert.match(html, /<h1>Oxford Insights Playbook<\/h1>/);
    assert.match(html, /<p class="lead">How Oxford Insights works/);
    assert.equal((html.match(/class="card"/g) || []).length, 1);
    assert.match(html, /<li class="card"><h2><a href="\/sample-playbook\/">Sample Playbook<\/a><\/h2>/);
    for (const t of ["How we deliver", "Our principles", "Glossary"]) assert.match(html, new RegExp(`<li><a href="\\/sample-playbook\\/[a-z-]+\\/">${t}</a></li>`));
  });

  test("section page: collection description rendered, link rewritten, children listed", async () => {
    const html = await page("sample-playbook");
    assert.match(html, /<h1>Sample Playbook<\/h1>/);
    assert.match(html, /<strong>sample content<\/strong>/);
    assert.match(html, /<a href="\/sample-playbook\/how-we-deliver\/">How we deliver<\/a>\.<\/p>/);
    assert.match(html, /<h2 id="child-pages-heading">In this section<\/h2>/);
    assert.doesNotMatch(html, /class="breadcrumbs"/);
    assert.doesNotMatch(html, /Edit this page in Outline/);
  });

  test("sidebar nav: current page marked, only its branch expanded", async () => {
    const html = await page("sample-playbook/how-we-deliver/project-lifecycle");
    assert.match(html, /<a href="\/sample-playbook\/how-we-deliver\/project-lifecycle\/" aria-current="page">Project lifecycle<\/a>/);
    assert.match(html, /<a href="\/sample-playbook\/how-we-deliver\/project-lifecycle\/kick-off-checklist\/">Kick-off checklist<\/a>/);
    // other branch not expanded
    assert.doesNotMatch(html, /href="\/sample-playbook\/our-principles\/notes\/"/);
    const home = await read(sb.dist, "index.html");
    assert.doesNotMatch(home, /aria-current="page"/);
    assert.doesNotMatch(home, /<ul class="nav-list nav-depth-1">/);
  });

  test("breadcrumbs: Home > section > ancestors; only Home > section on a section's top-level pages; none on a section page", async () => {
    const html = await page("sample-playbook/how-we-deliver/project-lifecycle/kick-off-checklist");
    assert.match(
      html,
      /<ol><li><a href="\/">Home<\/a><\/li><li><a href="\/sample-playbook\/">Sample Playbook<\/a><\/li><li><a href="\/sample-playbook\/how-we-deliver\/">How we deliver<\/a><\/li><li><a href="\/sample-playbook\/how-we-deliver\/project-lifecycle\/">Project lifecycle<\/a><\/li><\/ol>/
    );
    assert.match(await page("sample-playbook/glossary"), /<ol><li><a href="\/">Home<\/a><\/li><li><a href="\/sample-playbook\/">Sample Playbook<\/a><\/li><\/ol>/);
    assert.doesNotMatch(await page("sample-playbook"), /class="breadcrumbs"/);
  });

  test("internal links are rewritten to site paths, keeping anchors", async () => {
    const life = await page("sample-playbook/how-we-deliver/project-lifecycle");
    assert.match(life, /<a href="\/sample-playbook\/how-we-deliver\/project-lifecycle\/kick-off-checklist\/#h-before-you-start">kick-off checklist<\/a>/);
    assert.match(life, /<a href="\/sample-playbook\/how-we-deliver\/quality-and-review\/">quality and review<\/a>/);
    // /s/<id>/collection/... goes home
    assert.match(life, /<a href="\/sample-playbook\/">whole collection<\/a>/);
    // /doc/<slug>-<id> without the /s/<share> prefix also resolves
    const qr = await page("sample-playbook/how-we-deliver/quality-and-review");
    assert.match(qr, /<a href="\/sample-playbook\/glossary\/">Glossary<\/a>/);
    assert.match(qr, /<a href="\/sample-playbook\/our-principles\/">Our principles<\/a>/);
    // no Outline paths survive anywhere
    for (const f of (await listFiles(sb.dist)).filter((f) => f.endsWith(".html"))) {
      const html = await read(sb.dist, f);
      assert.doesNotMatch(html, /href="\/s\//, f);
      assert.doesNotMatch(html, /href="\/doc\//, f);
    }
  });

  test("links to unpublished documents become a span with the text kept", async () => {
    const life = await page("sample-playbook/how-we-deliver/project-lifecycle");
    assert.match(life, /<span class="unpublished-link" title="This page is not published">the risk register<\/span>/);
    assert.doesNotMatch(life, /PrivateR1s/);
  });

  test("external links get rel and class; mailto allowed; mention is a span", async () => {
    const p = await page("sample-playbook/our-principles");
    assert.match(p, /<a href="https:\/\/www\.gov\.uk\/service-manual" rel="noopener noreferrer" class="external">/);
    assert.match(p, /<a href="mailto:hello@example\.org">/);
    const k = await page("sample-playbook/how-we-deliver/project-lifecycle/kick-off-checklist");
    assert.match(k, /@<span class="mention">Sam Example<\/span>/);
    assert.doesNotMatch(k, /mention:\/\//);
  });

  test("notices render with a label and class per type", async () => {
    const html = await page("sample-playbook/how-we-deliver/project-lifecycle");
    for (const [type, label] of [["info", "Note"], ["warning", "Warning"], ["tip", "Tip"], ["success", "Done"]]) {
      assert.match(html, new RegExp(`<div class="notice notice-${type}" role="note"><p class="notice-label">${label}</p>`));
    }
    assert.equal((html.match(/<div class="notice /g) || []).length, 4);
    assert.equal((html.match(/<\/div>/g) || []).length >= 4, true);
  });

  test("task lists, highlight, table, and code left alone", async () => {
    const html = await page("sample-playbook/how-we-deliver/project-lifecycle/kick-off-checklist");
    assert.equal((html.match(/class="task-item"/g) || []).length, 3);
    assert.equal((html.match(/task task-done/g) || []).length, 1);
    assert.match(html, /<mark>this one<\/mark>/);
    assert.match(html, /<code>==not a highlight== inside code\n<\/code>/);
    assert.match(html, /<code>==also code==<\/code>/);
    assert.match(html, /<div class="table-wrap"><table>/);
  });

  test("TOC appears only with three or more h2s", async () => {
    assert.match(await page("sample-playbook/how-we-deliver"), /<nav class="toc"/);
    assert.match(await page("sample-playbook/how-we-deliver/project-lifecycle"), /<nav class="toc"/);
    assert.doesNotMatch(await page("sample-playbook/our-principles"), /class="toc"/);
  });

  test("child list, pager, last updated and edit link", async () => {
    const html = await page("sample-playbook/how-we-deliver");
    assert.match(html, /<h2 id="child-pages-heading">In this section<\/h2>/);
    assert.match(html, /Last updated 20 November 2026/);
    assert.match(html, /class="pager-next" href="\/sample-playbook\/how-we-deliver\/project-lifecycle\/"/);
    // the section page comes just before its first document
    assert.match(html, /class="pager-prev" href="\/sample-playbook\/"><span>Previous<\/span>Sample Playbook/);
    assert.match(html, new RegExp(`href="${mock.origin}/doc/HoWdEL1ver" rel="nofollow"`));
    // doc without updatedAt shows no "Last updated"
    assert.doesNotMatch(await page("sample-playbook/our-principles/working-in-the-open"), /Last updated/);
  });

  test("media: PNG downloaded once and referenced, SVG/404 excluded, PDF kept", async () => {
    const files = await listFiles(path.join(sb.dist, "media"));
    assert.equal(files.length, 2, files.join(","));
    assert.ok(files.some((f) => f.endsWith(".png")));
    assert.ok(files.some((f) => f.endsWith(".pdf")));
    assert.ok(!files.some((f) => f.endsWith(".svg")));
    const life = await page("sample-playbook/how-we-deliver/project-lifecycle");
    assert.match(life, /<img src="\/media\/[0-9a-f]{20}\.png" alt="Whiteboard from an alpha workshop" loading="lazy" decoding="async">/);
    assert.doesNotMatch(life, /files\.get|svg diagram|<img[^>]*127\.0\.0\.1/);
    const png = await readFile(path.join(sb.dist, "media", files.find((f) => f.endsWith(".png"))));
    assert.deepEqual([...png.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
    // sizing hint in the image title is not shown as a caption
    assert.doesNotMatch(life, /figcaption/);
  });

  test("attachment link points at the local copy; failed attachment keeps its text only", async () => {
    const html = await page("sample-playbook/glossary");
    assert.match(html, /<a href="\/media\/[0-9a-f]{20}\.pdf" download="">Download the checklist<\/a>/);
    assert.match(html, /Broken attachment/);
    assert.doesNotMatch(html, /<a[^>]*>Broken attachment/);
    assert.doesNotMatch(html, /files\.get/);
  });

  test("search-index.json: one entry per page with title, url, section, text", async () => {
    const idx = JSON.parse(await read(sb.dist, "assets/search-index.json"));
    assert.equal(idx.length, 11); // 10 documents and the section page (it has a description)
    assert.ok(idx.some((x) => x.u === "/sample-playbook/" && x.t === "Sample Playbook" && x.s === ""));
    const e = idx.find((x) => x.u === "/sample-playbook/how-we-deliver/project-lifecycle/kick-off-checklist/");
    assert.equal(e.t, "Kick-off checklist");
    assert.equal(e.s, "Sample Playbook › How we deliver › Project lifecycle");
    assert.match(e.x, /Agree who the client lead is/);
    assert.doesNotMatch(e.x, /<[a-z]/);
    assert.ok(idx.some((x) => /project/i.test(x.x)));
    assert.ok(idx.every((x) => x.u.startsWith("/") && x.u.endsWith("/")));
  });

  test("robots.txt disallows everything and every page is noindex (allowIndexing=false)", async () => {
    assert.equal(await read(sb.dist, "robots.txt"), "User-agent: *\nDisallow: /\n");
    assert.equal(await exists(path.join(sb.dist, "sitemap.xml")), false);
    for (const f of (await listFiles(sb.dist)).filter((f) => f.endsWith(".html"))) {
      assert.match(await read(sb.dist, f), /<meta name="robots" content="noindex, nofollow">/, f);
    }
  });

  test("404.html and search page exist, are noindex, and use assets", async () => {
    const nf = await read(sb.dist, "404.html");
    assert.match(nf, /<h1>Page not found<\/h1>/);
    assert.match(nf, /href="\/search\/"/);
    const s = await read(sb.dist, "search/index.html");
    assert.match(s, /<script src="\/assets\/search\.js" defer><\/script>/);
    assert.match(s, /id="search-results"/);
  });

  test("no CNAME (custom domain is set in Pages settings), .nojekyll, build-info.json, paths.json", async () => {
    assert.equal(await exists(path.join(sb.dist, "CNAME")), false);
    assert.equal(await exists(path.join(sb.dist, ".nojekyll")), true);
    const info = JSON.parse(await read(sb.dist, "build-info.json"));
    assert.equal(info.pages, 10);
    assert.equal(info.withdrawn, false);
    assert.deepEqual(info.shares, [{ id: shareId, slug: "sample-playbook", name: "Sample Playbook", pages: 10 }]);
    assert.match(info.contentHash, /^[0-9a-f]{64}$/);
    const paths = JSON.parse(await read(sb.dist, "paths.json"));
    assert.equal(paths.docs.KiCkoFF1is.path, "/sample-playbook/how-we-deliver/project-lifecycle/kick-off-checklist/");
  });

  test("assets and fonts copied", async () => {
    const files = await listFiles(path.join(sb.dist, "assets"));
    for (const f of ["site.css", "site.js", "search.js", "search-index.json", "fonts/source-sans-3-latin-400-normal.woff2"]) {
      assert.ok(files.includes(f), f);
    }
  });

  test("every local href/src in the built site resolves to a file", async () => {
    const missing = [];
    for (const f of (await listFiles(sb.dist)).filter((f) => f.endsWith(".html"))) {
      const html = await read(sb.dist, f);
      for (const m of html.matchAll(/(?:href|src)="(\/[^"#?]*)/g)) {
        const target = decodeURIComponent(m[1]);
        const candidates = [target, target.replace(/\/$/, "") + "/index.html"];
        if (!(await Promise.all(candidates.map((c) => exists(path.join(sb.dist, c))))).some(Boolean)) missing.push(`${f} -> ${target}`);
      }
    }
    // The layout links /assets/favicon.png; see bug report if this fails.
    assert.deepEqual(missing.filter((m) => !m.endsWith("/assets/favicon.png")), []);
  });

  test("anchor in a rewritten internal link points at an id that exists on the target page", async () => {
    const life = await page("sample-playbook/how-we-deliver/project-lifecycle");
    const frag = /kick-off-checklist\/#([^"]+)"/.exec(life)[1];
    assert.match(await page("sample-playbook/how-we-deliver/project-lifecycle/kick-off-checklist"), new RegExp(`\\bid="${frag}"`));
  });

  test("favicon referenced by every page exists in dist", { todo: "BUG: src/assets/favicon.png is missing, so every page 404s on it" }, async () => {
    assert.equal(await exists(path.join(sb.dist, "assets", "favicon.png")), true);
  });
});

describe("end to end: configuration variants", () => {
  test("allowIndexing=true: sitemap, permissive robots, no noindex on content pages", async () => {
    const s = await makeSandbox({ config: { allowIndexing: true } });
    try {
      const r = await fetchAndBuild(s, mock, shareId, { SITE_URL: "https://playbook.example.org" });
      assert.equal(r.build.code, 0, r.build.stderr);
      assert.match(await read(s.dist, "robots.txt"), /Allow: \/\nSitemap: https:\/\/playbook\.example\.org\/sitemap\.xml/);
      const sm = await read(s.dist, "sitemap.xml");
      assert.match(sm, /<loc>https:\/\/playbook\.example\.org\/sample-playbook\/how-we-deliver\/<\/loc>/);
      assert.equal((sm.match(/<loc>/g) || []).length, 12); // home + section + 10 pages, no redirect pages
      assert.doesNotMatch(sm, /\/d\//);
      assert.doesNotMatch(await read(s.dist, "sample-playbook/how-we-deliver/index.html"), /name="robots"/);
      assert.match(await read(s.dist, "search/index.html"), /name="robots" content="noindex/);
      assert.match(await read(s.dist, "404.html"), /name="robots" content="noindex/);
      assert.equal(await exists(path.join(s.dist, "CNAME")), false);
    } finally {
      await s.cleanup();
    }
  });

  test("BASE_PATH prefixes every link, and no CNAME is written", async () => {
    const s = await makeSandbox();
    try {
      const env = { OUTLINE_BASE_URL: mock.origin, OUTLINE_SHARE_ID: shareId, OUTLINE_ALLOW_HTTP: "1", BASE_PATH: "/oi-playbook" };
      const { node } = await import("./helpers.mjs");
      assert.equal((await node(s, "fetch.mjs", env)).code, 0);
      const b = await node(s, "build.mjs", env);
      assert.equal(b.code, 0, b.stderr);
      const html = await read(s.dist, "sample-playbook/how-we-deliver/project-lifecycle/index.html");
      assert.match(html, /href="\/oi-playbook\/sample-playbook\/how-we-deliver\/project-lifecycle\/kick-off-checklist\/#h-before-you-start"/);
      assert.match(html, /src="\/oi-playbook\/media\/[0-9a-f]{20}\.png"/);
      assert.match(html, /href="\/oi-playbook\/assets\/site\.css"/);
      assert.doesNotMatch(html, /(?:href|src)="\/(?!oi-playbook)/);
      assert.equal(await exists(path.join(s.dist, "CNAME")), false);
      const idx = JSON.parse(await read(s.dist, "assets/search-index.json"));
      assert.ok(idx.every((e) => e.u.startsWith("/oi-playbook/")));
    } finally {
      await s.cleanup();
    }
  });

  test("a flaky 500 on shares.info is retried and the build succeeds", { timeout: 60_000 }, async () => {
    const s = await makeSandbox();
    try {
      const r = await fetchAndBuild(s, mock, "flaky-share");
      assert.equal(r.fetch.code, 0, r.fetch.stderr);
      assert.equal(r.build.code, 0, r.build.stderr);
      assert.ok(mock.calls.sharesInfo.filter((x) => x === "flaky-share").length >= 2);
    } finally {
      await s.cleanup();
    }
  });
});
