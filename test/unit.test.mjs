import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { createRenderer, escapeHtml, htmlToText, slugify } from "../scripts/lib/markdown.mjs";
import { isPrivateIp, isWithdrawn, urlIdFromUrl } from "../scripts/fetch.mjs";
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
  test("never has a leading or trailing hyphen, even when truncation lands on a separator", () => {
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
  const doc = (id, title, parentId = null, shareId = "s", urlId = id.padEnd(10, "x")) => ({ id, title, parentId, shareId, urlId, text: "" });
  const content = (documents, sections = [{ id: "s", name: "Sec" }]) => ({ sections, order: documents.map((d) => d.id), documents });

  test("each share is a top-level section; documents nest under it with unique paths and reserved names avoided", () => {
    const t = buildTree(content([doc("a", "Search"), doc("b", "Media"), doc("c", "Child", "a"), doc("d", "Same"), doc("e", "Same"), doc("f", "Same")]));
    assert.deepEqual(t.roots.map((r) => r.path), ["/sec/"]);
    assert.deepEqual(t.flat.map((d) => d.path), ["/sec/", "/sec/search-2/", "/sec/search-2/child/", "/sec/media-2/", "/sec/same/", "/sec/same-2/", "/sec/same-3/"]);
    assert.equal(t.docs.length, 6);
    assert.equal(t.byUrlId.get("axxxxxxxxx").path, "/sec/search-2/");
    assert.equal(t.flat[2].parent.id, "a");
    assert.equal(t.flat[1].parent.isSection, true);
  });
  test("section names that are reserved or equal get a suffix, and slug overrides win", () => {
    const t = buildTree(content([], [{ id: "1", name: "Search" }, { id: "2", name: "Same" }, { id: "3", name: "Same" }, { id: "4", name: "Anything", slug: "custom" }, { id: "5", name: "D" }]));
    assert.deepEqual(t.roots.map((r) => r.path), ["/search-2/", "/same/", "/same-2/", "/custom/", "/d-2/"]);
  });
  test("documents attach to the section of their own share, in order", () => {
    const t = buildTree(content([doc("a", "One", null, "s1"), doc("b", "Two", null, "s2"), doc("c", "Three", null, "s1")], [{ id: "s1", name: "First" }, { id: "s2", name: "Second" }]));
    assert.deepEqual(t.flat.map((d) => d.path), ["/first/", "/first/one/", "/first/three/", "/second/", "/second/two/"]);
    assert.equal(t.bySectionShare.get("s2").children.length, 1);
  });
  test("the same document title in two sections does not collide", () => {
    const t = buildTree(content([doc("a", "Intro", null, "s1"), doc("b", "Intro", null, "s2")], [{ id: "s1", name: "First" }, { id: "s2", name: "Second" }]));
    assert.deepEqual(t.docs.map((d) => d.path), ["/first/intro/", "/second/intro/"]);
  });
  test("sections are not documents: not in docs or byUrlId; collection urlIds are indexed", () => {
    const t = buildTree(content([doc("a", "A")], [{ id: "s", name: "Sec", urlId: "CoLLecT1on" }]));
    assert.equal(t.docs.length, 1);
    assert.equal(t.byCollectionUrlId.get("CoLLecT1on").path, "/sec/");
    assert.equal(t.byUrlId.size, 1);
  });
  test("a document whose parent is missing goes to the top of its section", () => {
    const t = buildTree(content([doc("x", "Orphan", "gone")]));
    assert.equal(t.docs[0].path, "/sec/orphan/");
  });
  test("a document with no matching section is left out", () => {
    const t = buildTree(content([doc("x", "Lost", null, "nope")]));
    assert.equal(t.docs.length, 0);
  });
  test("ids in order but absent from documents are skipped", () => {
    const t = buildTree({ sections: [{ id: "s", name: "Sec" }], order: ["x", "y"], documents: [doc("x", "Only")] });
    assert.equal(t.docs.length, 1);
  });
  test("a title that slugifies to an existing slug-n gets a fresh suffix", () => {
    const t = buildTree(content([doc("a", "Same"), doc("b", "Same"), doc("c", "Same 2")]));
    assert.equal(new Set(t.docs.map((d) => d.path)).size, 3);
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
  test("comparison operators in prose are not highlights", () => assert.doesNotMatch(render("Use a == b and c == d in the filter.").html, /<mark>/));
  test("not applied inside link href or title", () => {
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
    assert.match(html, /<h2 id="h-a-b">A b<\/h2>/);
    assert.match(html, /<h2 id="h-a-b-1">A b<\/h2>/);
    assert.deepEqual(headings.map((h) => [h.level, h.id]), [[2, "h-a-b"], [2, "h-a-b-1"], [3, "h-c"]]);
  });
  test("heading text from inline code and emphasis", () => {
    const { headings } = render("## The `code` and *emph*");
    assert.equal(headings[0].text, "The code and emph");
  });
  test("heading ids are prefixed h- (as Outline does), so they cannot clash with template ids", () => {
    const reserved = ["main", "q", "toc-heading", "child-pages-heading", "site-nav", "search-status", "search-results"];
    const { html, headings } = render(reserved.map((r) => `## ${r}`).join("\n\n"));
    for (const h of headings) assert.match(h.id, /^h-/);
    assert.doesNotMatch(html, /id="(main|q|toc-heading|site-nav)"/);
  });
  test("heading id suffixes cannot clash with a literal heading of the same slug", () => {
    const ids = render("## a\n\n## a\n\n## a 1").headings.map((h) => h.id);
    assert.equal(new Set(ids).size, ids.length, ids.join(","));
    // Outline numbers repeats h-a, h-a-1, h-a-1-1
    assert.deepEqual(render("## a\n\n## a\n\n## a\n").headings.map((h) => h.id), ["h-a", "h-a-1", "h-a-1-1"]);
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
  test("htmlToText does not double-decode", () => {
    assert.equal(htmlToText("<p>&amp;lt;b&amp;gt;</p>"), "&lt;b&gt;");
  });
});

describe("renderer: tables, relative links, media names", () => {
  test("column alignment becomes a class, never a style attribute", () => {
    const { html } = render("| L | C | R | N |\n|:--|:-:|--:|---|\n| a | b | c | d |");
    assert.doesNotMatch(html, /style=/);
    assert.match(html, /<th class="align-left">L<\/th>/);
    assert.match(html, /<th class="align-center">C<\/th>/);
    assert.match(html, /<td class="align-right">c<\/td>/);
    assert.match(html, /<td>d<\/td>/);
  });
  test("alignment classes have CSS", { todo: "BUG: src/assets/site.css defines no .align-left/.align-center/.align-right, so table alignment is lost" }, async () => {
    const { readFile } = await import("node:fs/promises");
    const css = await readFile(new URL("../src/assets/site.css", import.meta.url), "utf8");
    for (const c of ["align-left", "align-center", "align-right"]) assert.match(css, new RegExp(`\\.${c}`), `site.css has no .${c}`);
  });
  test("<br> in a table cell is a line break; other tags stay escaped", () => {
    const { html } = render("| a | b |\n|---|---|\n| one<br>two<BR/>three | x<script>1</script><br >y |");
    assert.match(html, /<td>one<br>\s*two<br>\s*three<\/td>/);
    assert.doesNotMatch(html, /<script/);
    assert.match(html, /&lt;script&gt;1&lt;\/script&gt;<br>\s*y/);
    assert.doesNotMatch(render("a <br> b").html, /&lt;br/);
    assert.match(render("a <b>x</b>").html, /&lt;b&gt;/);
  });
  test("./ and ../ links keep their text and lose the link", () => {
    for (const href of ["./other", "../other", "./a/b.md", "../../x"]) {
      const { html } = render(`[text](${href})`);
      assert.match(html, /<span class="unpublished-link" title="This link is not available">text<\/span>/, href);
      assert.doesNotMatch(html, /<a /);
    }
  });
  test("media: links with a path, dots or odd characters are refused", () => {
    for (const name of ["../x.png", "..%2fx.png", "a/b.png", "x.png/../../y", "a b.png", 'x".png', "<x>.png", ".png", "x", "x.verylongext", "a".repeat(65) + ".png"]) {
      const l = render(`[f](media:${name.replace(/ /g, "%20")})`).html;
      assert.doesNotMatch(l, /<a /, name);
      const i = render(`![a](media:${name.replace(/ /g, "%20")})`).html;
      assert.doesNotMatch(i, /<img/, name);
    }
  });
  test("hash.ext media names are accepted", () => {
    assert.match(render("![a](media:0123456789abcdef0123.png)").html, /<img src="\/media\/0123456789abcdef0123\.png"/);
    assert.match(render("[a](media:0123456789abcdef0123.pdf)").html, /<a href="\/media\/0123456789abcdef0123\.pdf" download="">/);
  });
  test("unsafe links render as text, not as raw markdown", () => {
    for (const href of ["javascript:alert(1)", "vbscript:x", "data:text/html,x", "file:///etc/passwd", "ftp://x.test/f"]) {
      const { html } = render(`before [click me](${href}) after`);
      assert.match(html, /before <span class="unpublished-link" title="This link is not available">click me<\/span> after/, href);
    }
  });
  test("autolinked <javascript:...> is not a link", () => assert.doesNotMatch(render("<javascript:alert(1)>").html, /<a /));
  test("link to another share goes to Outline; own-share doc links use resolveInternal", () => {
    // resolveInternal is supplied by build.mjs; here only check it is called for /-paths and not for https
    const calls = [];
    createRenderer({ resolveInternal: (h) => (calls.push(h), "/x/"), mediaUrl: (n) => n }).render("[a](/s/other/doc/x-1234567890) [b](https://x.org)");
    assert.deepEqual(calls, ["/s/other/doc/x-1234567890"]);
  });
});

describe("renderer: highlight edge cases", () => {
  test("highlight inside emphasis", () => assert.match(render("**==a==**").html, /<strong><mark>a<\/mark><\/strong>/));
  test("a highlight inside link text renders as <a><mark>", () => {
    assert.match(render("[==a==](https://x.org)").html, /<a [^>]*><mark>a<\/mark><\/a>/);
    assert.match(render("[x ==a== y](https://x.org) and ![i ==b==](media:0123456789abcdef0123.png)").html, /<mark>a<\/mark>/);
  });
  test("a highlight inside a link label does not throw", () => assert.doesNotThrow(() => render("[==a==](https://x.org)")));
  test("=== is not a highlight", () => {
    assert.doesNotMatch(render("===a===").html, /<mark>/);
  });
  test("spaces inside are not highlights", () => {
    assert.doesNotMatch(render("== a ==").html, /<mark>/);
    assert.doesNotMatch(render("==a ==").html, /<mark>/);
  });
  test("does not span paragraphs and is bounded in length", () => {
    assert.doesNotMatch(render("==a\n\nb==").html, /<mark>/);
    assert.doesNotMatch(render(`==${"x".repeat(600)}==`).html, /<mark>/);
  });
});

describe("isPrivateIp", () => {
  const yes = ["0.0.0.0", "10.0.0.1", "10.255.255.255", "127.0.0.1", "127.1.2.3", "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.168.0.1", "100.64.0.1", "100.127.255.255",
    "192.0.0.1", "198.18.0.1", "198.19.255.255", "224.0.0.1", "255.255.255.255", "168.63.129.16",
    "::1", "::", "fc00::1", "fd12:3456::1", "fe80::1", "febf::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:7f00:1", "64:ff9b::1", "ff02::1", "not an ip", ""];
  const no = ["93.184.216.34", "8.8.8.8", "1.1.1.1", "172.15.255.255", "172.32.0.0", "100.63.255.255", "100.128.0.0", "198.17.0.1", "198.20.0.0", "169.253.0.1", "11.0.0.1", "223.255.255.255", "::ffff:8.8.8.8", "2606:4700:4700::1111", "2001:db8::1"];
  for (const ip of yes) test(`${JSON.stringify(ip)} is private`, () => assert.equal(isPrivateIp(ip), true));
  for (const ip of no) test(`${ip} is public`, () => assert.equal(isPrivateIp(ip), false));
});

describe("isWithdrawn", () => {
  test("only a real API error counts; look-alikes and junk do not", () => {
    for (const v of [null, undefined, {}, "x", 404, new Error("x"), Object.assign(new Error("x"), { status: 404, errorId: "not_found" }), { status: 403, errorId: "authorization_error" }]) {
      assert.equal(isWithdrawn(v), false, String(v));
    }
  });
});
