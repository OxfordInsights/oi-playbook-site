import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { createRenderer, escapeHtml, htmlToText, slugify } from "../scripts/lib/markdown.mjs";
import { urlIdFromUrl } from "../scripts/fetch.mjs";
import { buildTree } from "../scripts/build.mjs";

const render = (md, opts = {}) =>
  createRenderer({ resolveInternal: opts.resolveInternal ?? (() => null), mediaUrl: (n) => `/media/${n}` }).render(md);

describe("slugify", () => {
  const cases = [
    ["How we deliver", "how-we-deliver"],
    ["Quality & review", "quality-and-review"],
    ["Café résumé", "cafe-resume"],
    ["  --Leading and trailing--  ", "leading-and-trailing"],
    ["What's new? (2026)", "what-s-new-2026"],
    ["UPPER lower 123", "upper-lower-123"],
    ["", "page"],
    ["!!!", "page"],
    ["日本語", "page"],
    ["<script>alert(1)</script>", "script-alert-1-script"],
    ["a/b\\c..d", "a-b-c-d"],
    ["../../etc/passwd", "etc-passwd"],
  ];
  for (const [input, expected] of cases) test(JSON.stringify(input), () => assert.equal(slugify(input), expected));

  test("is at most 80 chars", () => assert.ok(slugify("word ".repeat(40)).length <= 80));
  test("never has a leading or trailing hyphen, even when truncation lands on a separator", {
    todo: "BUG: scripts/lib/markdown.mjs slugify() slices to 80 after trimming hyphens, so it can end in '-'",
  }, () => {
    const s = slugify("a".repeat(79) + " b");
    assert.doesNotMatch(s, /(^-|-$)/);
  });
  test("only [a-z0-9-] ever appears", () => {
    for (const t of ['"', "'", "%2e%2e", "ß", "İ", "ǅ", "\u0000", "💥", "a\nb", "ＡＢＣ"]) assert.match(slugify(t), /^[a-z0-9-]+$/);
  });
});

describe("urlIdFromUrl", () => {
  const cases = [
    ["/s/abc/doc/how-we-deliver-HoWdEL1ver", "HoWdEL1ver"],
    ["/doc/how-we-deliver-HoWdEL1ver", "HoWdEL1ver"],
    ["/s/abc/doc/HoWdEL1ver", "HoWdEL1ver"],
    ["/s/abc/doc/how-we-deliver-HoWdEL1ver#section", "HoWdEL1ver"],
    ["/s/abc/doc/how-we-deliver-HoWdEL1ver?x=1", "HoWdEL1ver"],
    ["/s/abc/doc/how-we-deliver-HoWdEL1ver/", "HoWdEL1ver"],
    ["/s/abc/doc/a-title-with-a-very-long-wordlonger-HoWdEL1ver", "HoWdEL1ver"],
    ["/s/abc/collection/x-CoLLecT1on", null],
    ["", null],
    ["/s/abc/doc/short", null],
  ];
  for (const [url, expected] of cases) test(JSON.stringify(url), () => assert.equal(urlIdFromUrl(url), expected));
  test("non-string input does not throw", () => {
    assert.equal(urlIdFromUrl(undefined), null);
    assert.equal(urlIdFromUrl(null), null);
  });
  test("slug containing a 10-char word before an 11-char urlId still finds the id at the end", () => {
    assert.equal(urlIdFromUrl("/doc/abcdefghij-HoWdEL1ver"), "HoWdEL1ver");
  });
});

describe("buildTree", () => {
  const doc = (id, title, parentId = null, urlId = id.padEnd(10, "x")) => ({ id, title, parentId, urlId, text: "" });
  test("nests, assigns unique paths, reserves site paths, resolves urlIds", () => {
    const content = {
      order: ["a", "b", "c", "d", "e", "f"],
      documents: [doc("a", "Search"), doc("b", "Media"), doc("c", "Child", "a"), doc("d", "Same"), doc("e", "Same"), doc("f", "Same")],
    };
    const t = buildTree(content);
    assert.deepEqual(t.flat.map((d) => d.path), ["/search-2/", "/search-2/child/", "/media-2/", "/same/", "/same-2/", "/same-3/"]);
    assert.equal(t.byUrlId.get("axxxxxxxxx").path, "/search-2/");
    assert.equal(t.flat[1].parent.id, "a");
  });
  test("a document whose parent is missing is promoted to the top level", () => {
    const t = buildTree({ order: ["x"], documents: [doc("x", "Orphan", "gone")] });
    assert.equal(t.roots.length, 1);
    assert.equal(t.flat[0].path, "/orphan/");
  });
  test("ids in order but absent from documents are skipped", () => {
    const t = buildTree({ order: ["x", "y"], documents: [doc("x", "Only")] });
    assert.equal(t.flat.length, 1);
  });
  test("a title that slugifies to an existing slug-n gets a fresh suffix", () => {
    const t = buildTree({ order: ["a", "b", "c"], documents: [doc("a", "Same"), doc("b", "Same"), doc("c", "Same 2")] });
    assert.equal(new Set(t.flat.map((d) => d.path)).size, 3);
  });
});

describe("renderer: notices", () => {
  for (const [type, label] of [["info", "Note"], ["warning", "Warning"], ["tip", "Tip"], ["success", "Done"]]) {
    test(type, () => {
      const { html } = render(`:::${type}\nSome **text**\n:::`);
      assert.match(html, new RegExp(`^<div class="notice notice-${type}" role="note"><p class="notice-label">${label}</p>\\n<p>Some <strong>text</strong></p>\\n</div>`));
    });
  }
  test("unknown type is left as text", () => assert.doesNotMatch(render(":::danger\nx\n:::").html, /class="notice/));
  test("notices can contain lists and links", () => {
    const { html } = render(":::info\n- one\n- [two](https://example.org)\n:::");
    assert.match(html, /<ul>\n<li>one<\/li>\n<li><a href="https:\/\/example\.org"/);
  });
  test("unclosed notice still closes its div", () => {
    const { html } = render(":::info\nopen ended");
    assert.equal((html.match(/<div/g) || []).length, (html.match(/<\/div>/g) || []).length);
  });
});

describe("renderer: task lists", () => {
  test("checked and unchecked", () => {
    const { html } = render("- [ ] one\n- [x] two\n- [X] three");
    assert.equal((html.match(/task-item/g) || []).length, 3);
    assert.equal((html.match(/task task-done/g) || []).length, 2);
    assert.match(html, /To do: <\/span>one/);
    assert.match(html, /Done: <\/span>two/);
  });
  test("nested and loose lists", () => {
    const { html } = render("- [ ] a\n\n- [x] b\n  - [ ] c");
    assert.equal((html.match(/task-item/g) || []).length, 3);
  });
  test("[ ] without a following space is plain text", () => assert.doesNotMatch(render("- [ ]x").html, /task-item/));
  test("a bracket in a normal bullet is untouched", () => assert.doesNotMatch(render("- [link](https://x.org) text").html, /task-item/));
  test("ordered lists work as well", () => assert.match(render("1. [x] done").html, /task-done/));
});

describe("renderer: highlights", () => {
  test("==text== becomes <mark>", () => assert.match(render("a ==b c== d").html, /a <mark>b c<\/mark> d/));
  test("not applied in fenced code", () => assert.match(render("```\n==x==\n```").html, /<code>==x==\n<\/code>/));
  test("not applied in fenced code with a language", () => assert.doesNotMatch(render("```js\nif (a ==b== c) {}\n```").html, /<mark>/));
  test("not applied in inline code", () => assert.match(render("see `==x==` here").html, /<code>==x==<\/code>/));
  test("not applied in indented code", () => assert.doesNotMatch(render("    ==x==\n").html, /<mark>/));
  test("works next to formatting", () => assert.match(render("==plain== and **bold**").html, /<mark>plain<\/mark> and <strong>bold<\/strong>/));
  test("a lone == is left alone", () => assert.doesNotMatch(render("a ==").html, /<mark>/));
  test("comparison operators in prose are not highlights", {
    todo: "BUG: scripts/lib/markdown.mjs highlight regex allows whitespace next to the ==, so 'if a == b and c == d' becomes <mark> b and c </mark>",
  }, () => assert.doesNotMatch(render("Use a == b and c == d in the filter.").html, /<mark>/));
  test("not applied inside link href or title", { todo: "BUG: scripts/lib/markdown.mjs render() applies ==..== to the whole HTML string, including attribute values" }, () => {
    const { html } = render('[a](https://example.org/?x==abc==) and [b](https://example.org/ "t ==hi== there")');
    assert.doesNotMatch(html, /<a [^>]*<mark>/);
    assert.match(html, /href="https:\/\/example\.org\/\?x==abc=="/);
  });
});

describe("renderer: links", () => {
  test("internal link resolved via resolveInternal; null makes a span", () => {
    const r = (href) => (href.includes("known") ? "/known/" : null);
    assert.match(render("[a](/s/x/doc/known-1234567890)", { resolveInternal: r }).html, /<a href="\/known\/">a<\/a>/);
    assert.match(render("[a](/s/x/doc/other-1234567890)", { resolveInternal: r }).html, /<span class="unpublished-link"[^>]*>a<\/span>/);
  });
  test("span links close with </span>, nested emphasis survives", () => {
    const { html } = render("[**bold** text](/s/x/doc/other-1234567890) after");
    assert.match(html, /<span class="unpublished-link" title="This page is not published"><strong>bold<\/strong> text<\/span> after/);
  });
  test("two links in a row close correctly", () => {
    const { html } = render("[a](/s/x/doc/n-1234567890) [b](https://x.org)");
    assert.match(html, /<span[^>]*>a<\/span> <a href="https:\/\/x\.org"[^>]*>b<\/a>/);
  });
  test("mention renders as plain span", () => assert.match(render("@[Sam](mention://a/user/b)").html, /@<span class="mention">Sam<\/span>/));
  test("media: links download, other schemes are refused", () => {
    assert.match(render("[f](media:abc.pdf)").html, /<a href="\/media\/abc\.pdf" download="">f<\/a>/);
    for (const bad of ["javascript:alert(1)", "JAVASCRIPT:alert(1)", "vbscript:x", "data:text/html,x", "file:///etc/passwd", "ftp://x.org/f", "  javascript:alert(1)"]) {
      assert.doesNotMatch(render(`[x](${bad})`).html, /<a /i, bad);
    }
  });
  test("protocol-relative URL never becomes a link", () => assert.doesNotMatch(render("[x](//evil.example/a)").html, /<a /));
  test("image: only local media is emitted, with escaped alt and optional caption", () => {
    assert.equal(render("![x](https://evil.example/a.png)").html, "<p></p>\n");
    assert.match(render('![a "b" <c>](media:h.png "A caption")').html, /<figure><img src="\/media\/h\.png" alt="a &quot;b&quot; &lt;c&gt;" loading="lazy" decoding="async"><figcaption>A caption<\/figcaption><\/figure>/);
    assert.doesNotMatch(render('![a](media:h.png " =300x200")').html, /figcaption/);
  });
  test("media name is URL-encoded by the caller, so odd names cannot break out", () => {
    const html = createRenderer({ resolveInternal: () => null, mediaUrl: (n) => `/media/${encodeURIComponent(n)}` }).render('![a](media:x"onerror="y.png)').html;
    assert.doesNotMatch(html, /onerror="/);
  });
});

describe("renderer: headings", () => {
  test("ids are slugs, duplicates numbered, h2 and h3 collected", () => {
    const { html, headings } = render("## A b\n\n## A b\n\n### C\n\n#### D");
    assert.match(html, /<h2 id="a-b">A b<\/h2>/);
    assert.match(html, /<h2 id="a-b-1">A b<\/h2>/);
    assert.deepEqual(headings.map((h) => [h.level, h.id]), [[2, "a-b"], [2, "a-b-1"], [3, "c"]]);
  });
  test("heading text from inline code and emphasis", () => {
    const { headings } = render("## The `code` and *emph*");
    assert.equal(headings[0].text, "The code and emph");
  });
  test("heading ids cannot clash with ids the page template uses", {
    todo: "BUG: heading ids are not namespaced, so a heading called 'Main', 'Q' or 'Toc heading' duplicates #main, #q, #toc-heading",
  }, () => {
    const reserved = ["main", "q", "toc-heading", "child-pages-heading", "site-nav", "search-status", "search-results"];
    const { headings } = render(reserved.map((r) => `## ${r}`).join("\n\n"));
    for (const h of headings) assert.ok(!reserved.includes(h.id), h.id);
  });
  test("heading id suffixes cannot clash with a literal heading of the same slug", {
    todo: "BUG: scripts/lib/markdown.mjs heading-ids: headings 'a', 'a', 'a 1' give ids a, a-1, a-1 (duplicate id)",
  }, () => {
    const ids = render("## a\n\n## a\n\n## a 1").headings.map((h) => h.id);
    assert.equal(new Set(ids).size, ids.length, ids.join(","));
  });
});

describe("renderer: misc", () => {
  test("tables are wrapped", () => assert.match(render("| a | b |\n|---|---|\n| 1 | 2 |").html, /^<div class="table-wrap"><table>/));
  test("raw html is escaped", () => {
    const { html } = render('<b onclick="x">hi</b> <script>1</script>');
    assert.doesNotMatch(html, /<b |<script/);
    assert.match(html, /&lt;b onclick=/);
  });
  test("linkify turns bare URLs into external links", () => assert.match(render("see https://example.org/x").html, /<a href="https:\/\/example\.org\/x" rel="noopener noreferrer" class="external">/));
  test("typographer: curly quotes", () => assert.match(render('"hi"').html, /“hi”/));
  test("empty and null input", () => {
    assert.equal(render("").html, "");
    assert.equal(render(null).html, "");
  });
});

describe("escapeHtml / htmlToText", () => {
  test("escapes all five characters", () => assert.equal(escapeHtml(`<a href="x">&'`), "&lt;a href=&quot;x&quot;&gt;&amp;&#39;"));
  test("handles null", () => assert.equal(escapeHtml(null), ""));
  test("htmlToText strips tags and decodes entities", () => assert.equal(htmlToText("<p>a &amp; b</p><script>x</script><p>c&nbsp;d</p>"), "a & b c d"));
  test("htmlToText does not double-decode", { todo: "BUG: scripts/lib/markdown.mjs htmlToText() decodes &amp; first, so '&amp;lt;' becomes '<'" }, () => {
    assert.equal(htmlToText("<p>&amp;lt;b&amp;gt;</p>"), "&lt;b&gt;");
  });
});
