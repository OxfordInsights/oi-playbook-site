import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { startMock } from "./mock-outline.mjs";
import { fetchAndBuild, listFiles, makeSandbox, read } from "./helpers.mjs";
import { shareId } from "./fixtures/hostile.mjs";

let mock, sb, res, htmlFiles, redirectFiles;
before(async () => {
  mock = await startMock();
  sb = await makeSandbox();
  res = await fetchAndBuild(sb, mock, shareId);
  const all = (await listFiles(sb.dist)).filter((f) => f.endsWith(".html"));
  htmlFiles = [];
  redirectFiles = [];
  for (const f of all) ((await read(sb.dist, f)).includes("<title>Redirecting</title>") ? redirectFiles : htmlFiles).push(f);
});
after(async () => {
  await mock.close();
  await sb.cleanup();
});

const ALLOWED_TAGS = new Set([
  "html", "head", "meta", "title", "link", "body", "a", "div", "aside", "span", "button", "form", "label", "input", "nav", "main", "footer",
  "article", "section", "ul", "ol", "li", "p", "h1", "h2", "h3", "h4", "h5", "h6", "em", "strong", "code", "pre", "mark", "img", "figure",
  "figcaption", "table", "thead", "tbody", "tr", "th", "td", "blockquote", "hr", "br", "script", "noscript", "del", "s", "sub", "sup", "ins",
]);

// A tiny tag scanner. Attribute values in our output never contain a raw ">" (escaped), so this is sound for the generated pages.
function tags(html) {
  const out = [];
  for (const m of html.matchAll(/<\/?([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s=>"']+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>"']+))?)*)\s*\/?>/g)) {
    const attrs = {};
    for (const a of m[2].matchAll(/([^\s=>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+)))?/g)) attrs[a[1].toLowerCase()] = a[2] ?? a[3] ?? a[4] ?? "";
    if (!m[0].startsWith("</")) out.push({ name: m[1].toLowerCase(), attrs, raw: m[0] });
  }
  return out;
}

describe("security: scanner self-test", () => {
  test("the tag scanner would catch injected markup", () => {
    const ts = tags('<p>x</p><img src=x onerror=alert(1)><a HREF="javascript:alert(1)" onclick=\'y\'>z</a><script>1</script>');
    assert.deepEqual(ts.map((t) => t.name), ["p", "img", "a", "script"]);
    assert.ok("onerror" in ts[1].attrs);
    assert.equal(ts[2].attrs.href, "javascript:alert(1)");
    assert.ok("onclick" in ts[2].attrs);
  });
});

describe("security: build output for hostile content", () => {
  test("fetch and build succeed on the hostile share", () => {
    assert.equal(res.fetch.code, 0, res.fetch.stderr);
    assert.equal(res.build.code, 0, res.build.stderr);
    assert.equal(htmlFiles.length >= 6, true);
  });

  test("tag scanner sees no unexpected tags (script, iframe, svg, object, style, base, form actions) in any page", async () => {
    for (const f of htmlFiles) {
      const html = await read(sb.dist, f);
      const ts = tags(html);
      for (const t of ts) {
        assert.ok(ALLOWED_TAGS.has(t.name), `${f}: unexpected <${t.name}>: ${t.raw}`);
      }
      // the only <form> is the site search form, to the site's own /search/
      for (const t of ts.filter((t) => t.name === "form")) assert.equal(t.attrs.action, "/search/", f);
      assert.equal(ts.filter((t) => t.name === "form").length, (html.match(/<form/g) || []).length, f);
      // only one <input>, the search box
      assert.equal(ts.filter((t) => t.name === "input").length, 1, f);
    }
  });

  test("no inline <script>: every script has a same-origin src and no body", async () => {
    for (const f of htmlFiles) {
      const html = await read(sb.dist, f);
      const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
      assert.ok(scripts.length >= 1, f);
      for (const [, attrs, body] of scripts) {
        assert.match(attrs, /\bsrc="\/assets\/(site|search)\.js"/, `${f}: ${attrs}`);
        assert.equal(body.trim(), "", `${f}: inline script body`);
      }
      assert.equal((html.match(/<script/gi) || []).length, scripts.length, f);
    }
  });

  test("no event-handler or style attributes on any element", async () => {
    for (const f of htmlFiles) {
      for (const t of tags(await read(sb.dist, f))) {
        for (const a of Object.keys(t.attrs)) {
          assert.ok(!/^on/.test(a), `${f}: ${t.raw}`);
          assert.notEqual(a, "style", `${f}: ${t.raw}`);
          assert.ok(!/^(srcdoc|formaction|xlink:href)$/.test(a), `${f}: ${t.raw}`);
        }
      }
    }
  });

  test("every href/src uses an allowed scheme (relative, #, https, mailto, tel)", async () => {
    for (const f of htmlFiles) {
      for (const t of tags(await read(sb.dist, f))) {
        for (const k of ["href", "src", "action", "data"]) {
          const v = t.attrs[k];
          if (v === undefined) continue;
          const decoded = v.replace(/&amp;/g, "&").trim();
          // The canonical link (https, our own domain) and the staff edit link (Outline base URL) are the two absolute URLs we generate.
          if (t.name === "link" && t.attrs.rel === "canonical") continue;
          if (t.name === "a" && t.attrs.class === "edit-link") { assert.equal(decoded.startsWith(mock.origin + "/doc/"), true, t.raw); continue; }
          assert.match(decoded, /^(\/(?!\/)|#|https:|mailto:|tel:)/i, `${f}: ${t.raw}`);
          assert.doesNotMatch(decoded, /^\s*(javascript|vbscript|data|file):/i, `${f}: ${t.raw}`);
        }
      }
    }
  });

  test("no javascript:/vbscript:/data: URL appears inside any attribute, even escaped", async () => {
    for (const f of htmlFiles) {
      const html = await read(sb.dist, f);
      for (const m of html.matchAll(/="([^"]*)"/g)) {
        assert.doesNotMatch(m[1], /^\s*(javascript|vbscript|data|file)\s*:/i, `${f}: ${m[0]}`);
      }
    }
  });

  test("external <a> links carry rel=noopener; no target=_blank without it", async () => {
    for (const f of htmlFiles) {
      for (const t of tags(await read(sb.dist, f)).filter((t) => t.name === "a" && /^https?:/.test(t.attrs.href ?? ""))) {
        if (new URL(t.attrs.href.replace(/&amp;/g, "&")).host === "127.0.0.1:" + mock.port) continue; // edit link uses rel=nofollow
        assert.match(t.attrs.rel ?? "", /noopener/, `${f}: ${t.raw}`);
      }
    }
  });

  test("raw HTML from content is shown as text: angle brackets are escaped", async () => {
    const html = await read(sb.dist, "hostile-script-alert-collection-script-sample/title-img-src-x-onerror-alert-1-and-quotes/index.html");
    assert.match(html, /&lt;script&gt;alert\(&#39;x&#39;\)|&lt;script&gt;alert\(‘x’\)&lt;\/script&gt;/);
    assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
    assert.doesNotMatch(html, /<img[^>]*onerror/i);
    assert.doesNotMatch(html, /<script>alert/i);
  });

  test("HTML in titles and headings is escaped in <title>, h1, nav, breadcrumbs, TOC, pager and child list", async () => {
    const child = await read(sb.dist, "hostile-script-alert-collection-script-sample/title-img-src-x-onerror-alert-1-and-quotes/script-alert-t2-script/index.html");
    assert.match(child, /<title>&quot;&gt;&lt;script&gt;alert\(&#39;t2&#39;\)&lt;\/script&gt; – /);
    assert.match(child, /<h1>&quot;&gt;&lt;script&gt;/);
    assert.match(child, /<li><a href="\/hostile-script-alert-collection-script-sample\/title-img-src-x-onerror-alert-1-and-quotes\/">Title &lt;img src=x onerror=alert\(1\)&gt; &amp; &quot;quotes&quot;<\/a><\/li>/);
    assert.match(child, /class="pager-prev"[^>]*><span>Previous<\/span>Title &lt;img/);
    for (const f of htmlFiles) {
      const html = await read(sb.dist, f);
      assert.doesNotMatch(html, /<script>alert|<img src=x|"><script/i, f);
    }
  });

  test('heading text containing "><script> is escaped in text, id and TOC; ids are safe slugs', async () => {
    const html = await read(sb.dist, "hostile-script-alert-collection-script-sample/title-img-src-x-onerror-alert-1-and-quotes/index.html");
    for (const m of html.matchAll(/\bid="([^"]*)"/g)) assert.match(m[1], /^[a-z0-9-]+$/);
    for (const m of html.matchAll(/href="#([^"]*)"/g)) if (m[1] !== "main") assert.match(m[1], /^h-[a-z0-9-]+$/);
    assert.match(html, /<h2 id="h-heading-script-alert-1-script">Heading &quot;&gt;&lt;script&gt;alert\(1\)&lt;\/script&gt;<\/h2>/);
  });

  test("markdown link titles and URLs with quotes cannot break out of the attribute", async () => {
    const html = await read(sb.dist, "hostile-script-alert-collection-script-sample/title-img-src-x-onerror-alert-1-and-quotes/index.html");
    assert.match(html, /title="x&quot; onmouseover=&quot;alert\(1\)"/);
    assert.match(html, /href="https:\/\/example\.org\/%22onmouseover=%22alert\(1\)"/);
    for (const f of htmlFiles) {
      for (const t of tags(await read(sb.dist, f))) assert.ok(!("onmouseover" in t.attrs) && !("onerror" in t.attrs), `${f}: ${t.raw}`);
    }
  });

  test("dangerous-scheme links and images are not rendered as links or images", async () => {
    const html = await read(sb.dist, "hostile-script-alert-collection-script-sample/title-img-src-x-onerror-alert-1-and-quotes/index.html");
    assert.doesNotMatch(html, /href="\s*(javascript|vbscript|data|file|ftp):/i);
    assert.doesNotMatch(html, /<img/); // hostile images (js:, data:, remote) are all dropped
    assert.doesNotMatch(html, /href="\/\/evil/);
    assert.match(html, /<span class="unpublished-link"[^>]*>proto-relative<\/span>/);
  });

  test("mentions render as text spans, never links, even with hostile names or ids", async () => {
    const html = await read(sb.dist, "hostile-script-alert-collection-script-sample/title-img-src-x-onerror-alert-1-and-quotes/index.html");
    assert.match(html, /<span class="mention">Mallory &lt;script&gt;/);
    assert.match(html, /<span class="mention">Evil<\/span>/);
    assert.doesNotMatch(html, /mention:/);
  });

  test("unpublished-link target with quote injection cannot add attributes", async () => {
    const html = await read(sb.dist, "hostile-script-alert-collection-script-sample/title-img-src-x-onerror-alert-1-and-quotes/script-alert-t2-script/index.html");
    assert.match(html, /<span class="unpublished-link" title="This page is not published">unpublished<\/span>/);
    assert.doesNotMatch(html, /NotPublish1|onmouseover/);
  });

  test("collection description (home page) is sanitised", async () => {
    const home = await read(sb.dist, "index.html");
    assert.match(home, /<title>Oxford Insights Playbook<\/title>/);
    assert.match(home, /<li class="card"><h2><a href="\/hostile-script-alert-collection-script-sample\/">Hostile &lt;script&gt;alert\(&#39;collection&#39;\)&lt;\/script&gt; sample<\/a>/);
    for (const html of [home, await read(sb.dist, "hostile-script-alert-collection-script-sample/index.html")]) {
      assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)|<img|href="javascript:/i);
    }
    assert.match(await read(sb.dist, "hostile-script-alert-collection-script-sample/index.html"), /<h1>Hostile &lt;script&gt;/);
  });

  test("meta description is escaped and cannot close its attribute", async () => {
    for (const f of htmlFiles) {
      const html = await read(sb.dist, f);
      const m = /<meta name="description" content="([^"]*)">/.exec(html);
      assert.ok(m, f);
      assert.doesNotMatch(m[1], /[<>]/);
    }
  });

  test("CSP meta is first-party only and present, once, in <head> of every page", async () => {
    for (const f of htmlFiles) {
      const html = await read(sb.dist, f);
      const metas = [...html.matchAll(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/g)];
      assert.equal(metas.length, 1, f);
      const head = html.slice(0, html.indexOf("</head>"));
      assert.ok(head.includes(metas[0][0]), `${f}: CSP not in head`);
      const csp = metas[0][1];
      for (const d of ["default-src 'self'", "script-src 'self'", "object-src 'none'", "base-uri 'none'", "style-src 'self'", "img-src 'self'"]) {
        assert.ok(csp.includes(d), `${f}: ${d}`);
      }
      assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval|\*|https?:|data:/, f);
      // CSP must be before any script/link/img so it applies to them
      assert.ok(head.indexOf("Content-Security-Policy") < head.indexOf("<link"), f);
    }
  });

  test("no external resources are loaded by any page (links to other sites are only <a>)", async () => {
    for (const f of htmlFiles) {
      for (const t of tags(await read(sb.dist, f))) {
        if (["link", "script", "img", "iframe", "source", "embed"].includes(t.name)) {
          if (t.name === "link" && t.attrs.rel === "canonical") continue;
          const v = t.attrs.href ?? t.attrs.src ?? "";
          assert.match(v, /^\//, `${f}: ${t.raw}`);
        }
      }
    }
  });

  test("search-index.json is valid JSON of strings; search.js builds results with textContent only", async () => {
    const idx = JSON.parse(await read(sb.dist, "assets/search-index.json"));
    assert.equal(idx.length, 4); // 3 documents and the section page
    for (const e of idx) {
      for (const k of ["t", "u", "s", "h", "x"]) assert.equal(typeof e[k], "string");
      assert.match(e.u, /^\/[a-z0-9\/-]*$/); // urls are slugs only
      assert.doesNotMatch(e.u, /[<>"']/);
    }
    const js = (await read(sb.dist, "assets/search.js")).replace(/\/\/.*$/gm, "");
    assert.doesNotMatch(js, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/);
    assert.match(js, /textContent/);
    // Index keeps the hostile text as *text* (escaped markup was decoded for searching). Safe only because of the above.
    assert.ok(idx.some((e) => e.x.includes("<script>")), "expected hostile text in index as inert text");
  });

  test("site.js does not use dynamic HTML or eval", async () => {
    assert.doesNotMatch(await read(sb.dist, "assets/site.js"), /innerHTML|eval\(|new Function|document\.write/);
  });

  test("hostile media: remote https image and svg are never copied into dist/media", async () => {
    const media = await listFiles(path.join(sb.dist, "media"));
    assert.deepEqual(media.filter((m) => !/\.(png|jpg|gif|webp|avif|pdf|csv|docx|xlsx|pptx)$/.test(m)), []);
  });

  test("build output tree has no files outside the expected set (no path traversal from titles)", async () => {
    const files = await listFiles(sb.dist);
    for (const f of files) assert.doesNotMatch(f, /\.\.|[<>"']|^\//, f);
  });
});

describe("security: redirect pages (/d/<urlId>/)", () => {
  test("one per document, with a locked-down CSP, no script, no content, relative target", async () => {
    assert.equal(redirectFiles.length, 3);
    for (const f of redirectFiles) {
      assert.match(f, /^d\/[A-Za-z0-9_-]+\/index\.html$/);
      const html = await read(sb.dist, f);
      assert.match(html, /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'">/);
      assert.match(html, /<meta name="robots" content="noindex, nofollow">/);
      assert.doesNotMatch(html, /<script|<img|<iframe|<style| on\w+=/i);
      const ts = tags(html);
      for (const t of ts) assert.ok(["html", "head", "meta", "title", "link", "body", "p", "a"].includes(t.name), `${f}: <${t.name}>`);
      const refresh = ts.find((t) => t.name === "meta" && t.attrs["http-equiv"] === "refresh");
      const target = /url=(.*)$/.exec(refresh.attrs.content)[1].replace(/&amp;/g, "&");
      assert.match(target, /^\/(?!\/)[a-z0-9\/-]*$/);
      assert.equal(ts.find((t) => t.name === "a").attrs.href, target);
      assert.doesNotMatch(html, /Hostile|<h1/);
    }
  });
});

describe("security: fetch", () => {
  test("single-line fenced code that looks like an image is not rewritten", async () => {
    const cached = JSON.parse(await readFile(path.join(sb.cache, "content.json"), "utf8"));
    const doc = cached.documents.find((d) => d.urlId === "HoStile3rd");
    assert.match(doc.text, /write !\[alt\]\(\/api\/files\.get\?key=png-code\) or !\[gone\]\(\/api\/files\.get\?key=missing-code\)\./);
  });

  test("fetch never sends the x-api-version header or credentials, and always sends shareId with documents.info", () => {
    for (const c of mock.calls.documentsInfo) {
      assert.equal(c.apiVersion, null);
      assert.equal(c.shareId, shareId);
    }
  });
});
