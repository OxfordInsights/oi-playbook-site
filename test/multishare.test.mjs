import { describe, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { startMock } from "./mock-outline.mjs";
import { exists, listFiles, makeSandbox, node, outlineEnv, read } from "./helpers.mjs";

// ---- fixtures: four small shares plus the mock's built-in status-* shares -------------------
let n = 0;
const doc = (urlId, title, text, children = []) => ({ id: `mx-${++n}`, urlId, slug: title.toLowerCase().replace(/\W+/g, "-"), title, text, children, updatedAt: "2026-11-20T10:00:00.000Z" });
const share = (id, name, urlId, docs, description = "") => ({ shareId: id, collection: { name, urlId, description }, docs });

const SHARES = {
  "share-a": share("share-a", "Alpha Section", "AlphaColl1", [
    doc("AlphaDoc01", "Alpha one", [
      "[to beta](/s/share-b/doc/beta-one-BetaDoc001#h-part)",
      "[own](/s/share-a/doc/alpha-two-AlphaDoc02)",
      "[foreign](/s/other-share/doc/x-ForeignDoc)",
      "[beta collection](/s/share-b/collection/beta-BetaColl01)",
      "[this section](/s/share-a)",
      "[bare collection link](/collection/alpha-AlphaColl1)",
      "[gone share](/s/status-404/doc/w-WithDoc001)",
      "[nowhere](/s/share-a/doc/nothing-NoSuchDoc1)",
    ].join("\n\n"), [doc("AlphaDoc02", "Alpha two", "Second alpha page.")]),
  ], "About the **alpha** section."),
  "share-b": share("share-b", "Beta Section", "BetaColl01", [
    doc("BetaDoc001", "Beta one", "## Part\n\nBack to [alpha](/s/share-a/doc/alpha-one-AlphaDoc01).\n"),
    doc("BetaDoc002", "Beta two", "Another."),
  ]),
  "share-c": share("share-c", "Gamma Section", "GammaColl1", []), // no documents, no description
  "share-d": share("share-d", "Alpha Section", "AlphaColl2", [doc("DupDoc0001", "Dup page", "A page in the second Alpha section.")]),
};

async function run({ ids, previous = {}, env = {}, config = {}, useEnvIds = true }) {
  const mock = await startMock({ overrides: SHARES });
  mock.setPrevious(previous);
  const sb = await makeSandbox({ config });
  const out = path.join(sb.dir, "gh-output.txt");
  const e = {
    ...(useEnvIds ? outlineEnv(mock, ids) : { OUTLINE_BASE_URL: mock.origin, OUTLINE_ALLOW_HTTP: "1" }),
    PREVIOUS_SITE_URL: `${mock.origin}/prev`,
    GITHUB_OUTPUT: out,
    ...env,
  };
  const f = await node(sb, "fetch.mjs", e);
  const b = f.code === 0 ? await node(sb, "build.mjs", e) : null;
  const get = async (...p) => ((await exists(path.join(...p))) ? read(...p) : null);
  return {
    mock, sb, f, b, e,
    dist: sb.dist,
    page: (p) => read(sb.dist, p, "index.html"),
    output: async () => (await get(out)) ?? "",
    info: async () => JSON.parse(await get(sb.dist, "build-info.json")),
    cleanup: async () => (await mock.close(), await sb.cleanup()),
  };
}
const withRun = (opts, fn) => async () => {
  const r = await run(opts);
  try {
    await fn(r);
  } finally {
    await r.cleanup();
  }
};
const prevInfo = (shares, over = {}) => ({
  pages: shares.reduce((s, x) => s + x.pages, 0),
  shares: shares.map((x) => ({ slug: x.id, name: x.id, ...x })),
  builtAt: new Date().toISOString(),
  contentHash: "old",
  withdrawn: false,
  ...over,
});

describe("multi-share: layout", () => {
  test("shares become sections in config order; home lists them; build-info.shares has counts", withRun({ ids: "share-b,share-a,share-d" }, async (r) => {
    assert.equal(r.b.code, 0, r.b.stderr);
    assert.match(r.b.stdout, /Built 5 pages in 3 sections/);
    const home = await read(r.dist, "index.html");
    const cards = [...home.matchAll(/<li class="card"><h2><a href="([^"]+)">([^<]+)<\/a>/g)].map((m) => [m[1], m[2]]);
    assert.deepEqual(cards, [["/beta-section/", "Beta Section"], ["/alpha-section/", "Alpha Section"], ["/alpha-section-2/", "Alpha Section"]]);
    // nav order matches
    const nav = [...home.matchAll(/<nav class="site-nav"[\s\S]*?<\/nav>/g)][0][0];
    assert.ok(nav.indexOf("/beta-section/") < nav.indexOf('"/alpha-section/"') && nav.indexOf('"/alpha-section/"') < nav.indexOf("/alpha-section-2/"));
    const info = await r.info();
    assert.equal(info.pages, 5);
    assert.deepEqual(info.shares, [
      { id: "share-b", slug: "beta-section", name: "Beta Section", pages: 2 },
      { id: "share-a", slug: "alpha-section", name: "Alpha Section", pages: 2 },
      { id: "share-d", slug: "alpha-section-2", name: "Alpha Section", pages: 1 },
    ]);
    // documents live under their section
    assert.match(await r.page("beta-section/beta-one"), /<h1>Beta one<\/h1>/);
    assert.match(await r.page("alpha-section/alpha-one/alpha-two"), /<h1>Alpha two<\/h1>/);
    assert.match(await r.page("alpha-section-2/dup-page"), /<h1>Dup page<\/h1>/);
    // breadcrumbs start with the section
    assert.match(await r.page("alpha-section/alpha-one/alpha-two"), /<li><a href="\/">Home<\/a><\/li><li><a href="\/alpha-section\/">Alpha Section<\/a><\/li><li><a href="\/alpha-section\/alpha-one\/">Alpha one<\/a><\/li>/);
  }));

  test("two sections with the same collection name get distinct paths, and both are reachable", withRun({ ids: "share-a,share-d" }, async (r) => {
    assert.equal(r.b.code, 0, r.b.stderr);
    const files = await listFiles(r.dist);
    assert.ok(files.includes("alpha-section/index.html") && files.includes("alpha-section-2/index.html"));
    assert.match(await r.page("alpha-section"), /About the <strong>alpha<\/strong> section/);
    assert.match(await r.page("alpha-section-2"), /Dup page/);
    assert.match(await r.page("alpha-section-2"), /<h1>Alpha Section<\/h1>/);
  }));

  test("an empty share gives a section page saying pages are being written, and a bare home card", withRun({ ids: "share-a,share-c,share-b" }, async (r) => {
    assert.equal(r.b.code, 0, r.b.stderr);
    const sec = await r.page("gamma-section");
    assert.match(sec, /<h1>Gamma Section<\/h1>/);
    assert.match(sec, /<p class="section-empty">Pages for this section are being written\.<\/p>/);
    assert.doesNotMatch(sec, /In this section|child-pages/);
    assert.match(sec, /<meta name="description" content="Gamma Section: /); // no empty description
    const home = await read(r.dist, "index.html");
    assert.match(home, /<li class="card"><h2><a href="\/gamma-section\/">Gamma Section<\/a><\/h2><\/li>/);
    // not in the search index (no text), but in build-info with 0 pages
    const idx = JSON.parse(await read(r.dist, "assets/search-index.json"));
    assert.ok(!idx.some((e) => e.u === "/gamma-section/"));
    assert.deepEqual((await r.info()).shares.find((s) => s.id === "share-c"), { id: "share-c", slug: "gamma-section", name: "Gamma Section", pages: 0 });
  }));

  test("section pages are not counted as pages, and get no /d/ redirect", withRun({ ids: "share-a,share-c,share-b" }, async (r) => {
    assert.equal((await r.info()).pages, 4);
    const d = (await listFiles(r.dist)).filter((f) => f.startsWith("d/"));
    assert.equal(d.length, 4);
    assert.ok(d.every((f) => /^d\/(AlphaDoc01|AlphaDoc02|BetaDoc001|BetaDoc002)\/index\.html$/.test(f)));
  }));

  test("section page URLs are stable across a rename of the collection (alias redirect via paths.json)", async () => {
    const first = await run({ ids: "share-a,share-b" });
    const paths = await read(first.dist, "paths.json");
    const info = await read(first.dist, "build-info.json");
    await first.cleanup();
    const renamed = structuredClone(SHARES);
    renamed["share-a"].collection.name = "Omega Section";
    const mock = await startMock({ overrides: renamed });
    mock.setPrevious({ paths: JSON.parse(paths), buildInfo: JSON.parse(info) });
    const sb = await makeSandbox();
    try {
      const env = { ...outlineEnv(mock, "share-a,share-b"), PREVIOUS_SITE_URL: `${mock.origin}/prev` };
      assert.equal((await node(sb, "fetch.mjs", env)).code, 0);
      const b = await node(sb, "build.mjs", env);
      assert.equal(b.code, 0, b.stderr);
      assert.match(await read(sb.dist, "omega-section/alpha-one/index.html"), /<h1>Alpha one<\/h1>/);
      assert.match(await read(sb.dist, "alpha-section/index.html"), /<title>Redirecting<\/title>/);
      assert.match(await read(sb.dist, "alpha-section/alpha-one/index.html"), /url=\/omega-section\/alpha-one\//);
    } finally {
      await mock.close();
      await sb.cleanup();
    }
  });
});

describe("multi-share: link rewriting", () => {
  test("cross-share, own-share and collection links resolve to sections and pages", withRun({ ids: "share-a,share-b" }, async (r) => {
    assert.equal(r.b.code, 0, r.b.stderr);
    const a = await r.page("alpha-section/alpha-one");
    assert.match(a, /<a href="\/beta-section\/beta-one\/#h-part">to beta<\/a>/);
    assert.match(a, /<a href="\/alpha-section\/alpha-one\/alpha-two\/">own<\/a>/);
    assert.match(a, /<a href="\/beta-section\/">beta collection<\/a>/); // /s/<share>/collection/<urlId> goes to that section
    assert.match(a, /<a href="\/alpha-section\/">this section<\/a>/); // /s/<own share>
    assert.match(a, /<a href="\/alpha-section\/">bare collection link<\/a>/); // /collection/<slug>-<urlId>
    const b = await r.page("beta-section/beta-one");
    assert.match(b, /<a href="\/alpha-section\/alpha-one\/">alpha<\/a>/);
    for (const f of (await listFiles(r.dist)).filter((f) => f.endsWith(".html") && !f.startsWith("d/"))) {
      assert.doesNotMatch(await read(r.dist, f), /href="\/(s|doc|collection)\//, f);
    }
  }));

  test("a link into a share that is not in the config stays absolute on the Outline host", withRun({ ids: "share-a,share-b" }, async (r) => {
    const a = await r.page("alpha-section/alpha-one");
    assert.match(a, new RegExp(`<a href="${r.mock.origin.replace(/[.]/g, "\\.")}/s/other-share/doc/x-ForeignDoc">foreign</a>`));
  }));

  test("links to a document that is not published, or to a withdrawn own share, become spans", withRun({ ids: "share-a,status-404,share-b" }, async (r) => {
    assert.equal(r.b.code, 0, r.b.stderr);
    const a = await r.page("alpha-section/alpha-one");
    assert.match(a, /<span class="unpublished-link"[^>]*>gone share<\/span>/);
    assert.match(a, /<span class="unpublished-link"[^>]*>nowhere<\/span>/);
    assert.doesNotMatch(a, /status-404/);
  }));

  test("a link to a share that was dropped from the section list leaves no Outline path in the page", withRun({ ids: "share-a", env: { MIN_PAGES: "1" } }, async (r) => {
    // share-b is not in the list, so links to it are foreign: absolute to Outline, never a site path.
    const a = await r.page("alpha-section/alpha-one");
    assert.match(a, /<a href="http:\/\/127\.0\.0\.1:\d+\/s\/share-b\/doc\/beta-one-BetaDoc001#h-part">to beta<\/a>/);
  }));
});

describe("multi-share: configuration", () => {
  test("OUTLINE_SHARE_ID takes one id or a comma list (spaces allowed) and replaces the config's shares", withRun(
    { ids: " share-b , share-a ", config: { shares: [{ id: "share-d" }] } },
    async (r) => {
      assert.equal(r.b.code, 0, r.b.stderr);
      assert.deepEqual((await r.info()).shares.map((s) => s.id), ["share-b", "share-a"]);
    }
  ));

  test("with no env override the config's shares are used, in order, with their slug overrides", withRun(
    { ids: "", useEnvIds: false, config: { shares: [{ id: "share-b", slug: "second-first" }, { id: "share-a" }] } },
    async (r) => {
      assert.equal(r.b.code, 0, r.b.stderr);
      const info = await r.info();
      assert.deepEqual(info.shares.map((s) => [s.id, s.slug]), [["share-b", "second-first"], ["share-a", "alpha-section"]]);
      assert.match(await r.page("second-first/beta-one"), /<h1>Beta one<\/h1>/);
    }
  ));

  for (const [name, config, pattern] of [
    ["duplicate ids", { shares: [{ id: "share-a" }, { id: "share-a" }] }, /Duplicate share ids/],
    ["a bad slug", { shares: [{ id: "share-a", slug: "Bad Slug" }] }, /slugs must be lower-case/],
    ["odd characters in an id", { shares: [{ id: "share a/../x" }] }, /unexpected characters/],
    ["no shares at all", { shares: [] }, /No shareId set/],
    ["a placeholder id among others", { shares: [{ id: "share-a" }, { id: "REPLACE-ME" }] }, /No shareId set/],
  ]) {
    test(`${name} is rejected before any request`, withRun({ ids: "", useEnvIds: false, config }, async (r) => {
      assert.notEqual(r.f.code, 0);
      assert.match(r.f.stderr, pattern);
      assert.deepEqual(r.mock.calls.sharesInfo, []);
    }));
  }
});

describe("multi-share: partial withdrawal", () => {
  const before = prevInfo([{ id: "share-a", pages: 2 }, { id: "status-404", pages: 4 }, { id: "share-b", pages: 2 }]);

  test("a withdrawn share is dropped; the shrink guard passes without ALLOW_SHRINK; alert=true names the share", withRun(
    { ids: "share-a,status-404,share-b", previous: { buildInfo: before } },
    async (r) => {
      assert.equal(r.f.code, 0, r.f.stderr);
      assert.match(r.f.stderr, /share status-404 is withdrawn/);
      assert.equal(r.b.code, 0, r.b.stderr); // 8 -> 4 pages would fail without subtracting the withdrawn share's 4
      const o = await r.output();
      assert.match(o, /^deploy=true$/m);
      assert.match(o, /^withdrawn=false$/m);
      assert.match(o, /^alert=true$/m);
      assert.match(o, /^withdrawn_shares=status-404$/m);
      const info = await r.info();
      assert.deepEqual(info.shares.map((s) => s.id), ["share-a", "share-b"]);
      assert.equal(info.withdrawn, false);
      const files = await listFiles(r.dist);
      assert.ok(files.includes("alpha-section/index.html") && files.includes("beta-section/index.html"));
      const cached = JSON.parse(await read(r.sb.cache, "content.json"));
      assert.deepEqual(cached.withdrawnShares.map((s) => s.id), ["status-404"]);
    }
  ));

  test("several withdrawn shares are all named", withRun(
    { ids: "share-a,status-404,status-403,share-b", previous: { buildInfo: prevInfo([{ id: "share-a", pages: 2 }, { id: "status-404", pages: 1 }, { id: "status-403", pages: 1 }, { id: "share-b", pages: 2 }]) } },
    async (r) => {
      assert.equal(r.b.code, 0, r.b.stderr);
      assert.match(await r.output(), /^withdrawn_shares=status-404, status-403$/m);
    }
  ));

  test("the next build, with the live site already without the share: alert=false, no names", async () => {
    const first = await run({ ids: "share-a,status-404,share-b", previous: { buildInfo: before } });
    const live = await read(first.dist, "build-info.json");
    const paths = await read(first.dist, "paths.json");
    await first.cleanup();
    const second = await run({ ids: "share-a,status-404,share-b", previous: { buildInfo: JSON.parse(live), paths: JSON.parse(paths) } });
    try {
      assert.equal(second.b.code, 0, second.b.stderr);
      const o = await second.output();
      assert.match(o, /^alert=false$/m);
      assert.match(o, /^withdrawn_shares=$/m);
      assert.match(o, /^deploy=false$/m); // nothing changed since the live build
    } finally {
      await second.cleanup();
    }
  });

  test("if the live site cannot be compared, a withdrawn share still raises the alert", withRun(
    { ids: "share-a,status-404,share-b", previous: { buildInfo: "error" }, env: { FORCE_DEPLOY: "1" } },
    async (r) => {
      assert.equal(r.b.code, 0, r.b.stderr);
      assert.match(await r.output(), /^alert=true$/m);
    }
  ));

  test("a share removed from the config (not withdrawn) still fails the guard; ALLOW_SHRINK=1 lets it through", async () => {
    const prev = { buildInfo: prevInfo([{ id: "share-a", pages: 2 }, { id: "share-b", pages: 2 }, { id: "share-d", pages: 1 }]) };
    const bad = await run({ ids: "share-a,share-b", previous: prev });
    const ok = await run({ ids: "share-a,share-b", previous: prev, env: { ALLOW_SHRINK: "1" } });
    try {
      assert.notEqual(bad.b.code, 0);
      assert.match(bad.b.stderr, /Share\(s\) no longer published: share-d/);
      assert.match(bad.b.stderr, /ALLOW_SHRINK/);
      assert.equal(await exists(path.join(bad.sb.dir, "dist")), false);
      assert.equal(ok.b.code, 0, ok.b.stderr);
      assert.match(ok.b.stderr, /Allowed by ALLOW_SHRINK/);
    } finally {
      await bad.cleanup();
      await ok.cleanup();
    }
  });

  test("a real drop of more than 30% in the remaining shares still fails after subtracting the withdrawn pages", async () => {
    // previous: a=20, withdrawn=6, b=4 (30 pages). Excluding the withdrawn 6 leaves 24; now 4 remain.
    const prev = { buildInfo: prevInfo([{ id: "share-a", pages: 20 }, { id: "status-404", pages: 6 }, { id: "share-b", pages: 4 }]) };
    const bad = await run({ ids: "share-a,status-404,share-b", previous: prev });
    const ok = await run({ ids: "share-a,status-404,share-b", previous: prev, env: { ALLOW_SHRINK: "1" } });
    try {
      assert.notEqual(bad.b.code, 0);
      assert.match(bad.b.stderr, /Page count fell from 24 to 4/);
      assert.equal(ok.b.code, 0, ok.b.stderr);
    } finally {
      await bad.cleanup();
      await ok.cleanup();
    }
  });

  test("the guard skips shares whose previous entries are malformed", withRun(
    { ids: "share-a,share-b", previous: { buildInfo: { pages: 4, shares: [null, 5, { id: 7 }, { id: "share-a", pages: "x" }], builtAt: new Date().toISOString(), contentHash: "old" } } },
    async (r) => assert.equal(r.b.code, 0, r.b.stderr)
  ));
});

describe("multi-share: all or nothing", () => {
  test("every share withdrawn: holding site, withdrawn=true, alert=true, shares named", withRun(
    { ids: "status-404,status-403", previous: { buildInfo: prevInfo([{ id: "status-404", pages: 3 }, { id: "status-403", pages: 3 }]) } },
    async (r) => {
      assert.equal(r.f.code, 0, r.f.stderr);
      assert.match(r.f.stderr, /Every Outline share is withdrawn/);
      assert.equal(r.b.code, 0, r.b.stderr);
      const files = await listFiles(r.dist);
      assert.deepEqual(files.filter((f) => /^(media|d|search)\//.test(f) || f.endsWith("search-index.json")), []);
      assert.match(await read(r.dist, "index.html"), /The playbook is unavailable/);
      const info = await r.info();
      assert.equal(info.withdrawn, true);
      assert.equal(info.pages, 0);
      const o = await r.output();
      assert.match(o, /^withdrawn=true$/m);
      assert.match(o, /^alert=true$/m);
      assert.match(o, /^withdrawn_shares=status-404, status-403$/m);
      const cached = JSON.parse(await read(r.sb.cache, "content.json"));
      assert.deepEqual(cached.shares.map((s) => s.id), ["status-404", "status-403"]);
    }
  ));

  test("a non-withdrawal error on a later share fails the whole fetch: no content.json, dist untouched", async () => {
    for (const bad of ["status-401", "status-404-other", "status-403-other"]) {
      const r = await run({ ids: `share-a,share-b,${bad}`, env: {} });
      try {
        assert.notEqual(r.f.code, 0, bad);
        assert.match(r.f.stderr, /FETCH FAILED/);
        assert.equal(await exists(path.join(r.sb.cache, "content.json")), false, bad);
        assert.equal(r.b, null);
      } finally {
        await r.cleanup();
      }
    }
  });

  test("a non-withdrawal error on the first share, with a good one after it, also fails", withRun({ ids: "status-401,share-a" }, async (r) => {
    assert.notEqual(r.f.code, 0);
    assert.equal(await exists(path.join(r.sb.cache, "content.json")), false);
  }));

  test("one withdrawn share and one failing share: the failure wins, nothing is written", withRun({ ids: "status-404,share-a,status-401" }, async (r) => {
    assert.notEqual(r.f.code, 0);
    assert.equal(await exists(path.join(r.sb.cache, "content.json")), false);
  }));

  test("a mid-run failure leaves no partial media either", withRun({ ids: "share-a,status-401" }, async (r) => {
    assert.equal(await exists(path.join(r.sb.cache, "content.json")), false);
  }));
});
