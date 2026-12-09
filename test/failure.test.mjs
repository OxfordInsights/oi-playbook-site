import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { startMock } from "./mock-outline.mjs";
import { exists, fetchAndBuild, listFiles, makeSandbox, node, outlineEnv, read } from "./helpers.mjs";
import { shareId } from "./fixtures/playbook.mjs";

let mock;
before(async () => (mock = await startMock()));
after(() => mock.close());

// Put a recognisable "live" site in dist/ and a cache in .cache/ so we can tell if they are touched.
async function seedLive(sb) {
  await mkdir(sb.dist, { recursive: true });
  await writeFile(path.join(sb.dist, "index.html"), "LIVE SITE");
  await mkdir(sb.cache, { recursive: true });
  await writeFile(path.join(sb.cache, "content.json"), "OLD CACHE");
}

describe("failure safety: fetch", () => {
  for (const [name, id, env] of [
    ["share is valid JSON without data", "nodata-share", {}],
    ["fewer documents than minPages", "tiny-share", {}],
    ["empty collection", "empty-share", {}],
    ["one document 404s on documents.info", "halfgone-share", {}],
  ]) {
    test(`${name}: exits non-zero, writes no content.json, leaves dist/ alone`, async () => {
      const sb = await makeSandbox();
      try {
        await seedLive(sb);
        const f = await node(sb, "fetch.mjs", outlineEnv(mock, id));
        assert.notEqual(f.code, 0, f.stdout);
        assert.match(f.stderr, /FETCH FAILED/);
        assert.equal(await read(sb.dist, "index.html"), "LIVE SITE");
        // A failed fetch must not leave a usable (partial) content.json behind.
        assert.equal(await exists(path.join(sb.cache, "content.json")), false);
        // So a build after a failed fetch also fails and still leaves dist/ alone.
        const b = await node(sb, "build.mjs", outlineEnv(mock, id));
        assert.notEqual(b.code, 0);
        assert.equal(await read(sb.dist, "index.html"), "LIVE SITE");
      } finally {
        await sb.cleanup();
      }
    });
  }

  test("placeholder share id is rejected before any request", async () => {
    const sb = await makeSandbox({ config: { shares: [{ id: "REPLACE-ME" }] } });
    try {
      const before = mock.calls.sharesInfo.length;
      const f = await node(sb, "fetch.mjs", { OUTLINE_BASE_URL: mock.origin, OUTLINE_ALLOW_HTTP: "1" });
      assert.notEqual(f.code, 0);
      assert.match(f.stderr, /No shareId set/);
      assert.equal(mock.calls.sharesInfo.length, before);
    } finally {
      await sb.cleanup();
    }
  });

  test("unreachable server: exits non-zero without hanging", { timeout: 60_000 }, async () => {
    const sb = await makeSandbox();
    try {
      await seedLive(sb);
      const f = await node(sb, "fetch.mjs", { OUTLINE_BASE_URL: "http://127.0.0.1:1", OUTLINE_SHARE_ID: shareId, OUTLINE_ALLOW_HTTP: "1" });
      assert.notEqual(f.code, 0);
      assert.equal(await read(sb.dist, "index.html"), "LIVE SITE");
    } finally {
      await sb.cleanup();
    }
  });

  test("MIN_PAGES env raises the floor", async () => {
    const sb = await makeSandbox();
    try {
      const f = await node(sb, "fetch.mjs", outlineEnv(mock, shareId, { MIN_PAGES: "11" }));
      assert.notEqual(f.code, 0);
      assert.match(f.stderr, /minimum is 11/);
    } finally {
      await sb.cleanup();
    }
  });
});

describe("takedown: share revoked", () => {
  for (const [name, id] of [["404 (unknown share)", "no-such-share"], ["404", "status-404"], ["403 authorization_error", "status-403"]]) {
    test(`HTTP ${name}: fetch exits 0 with a withdrawn marker, build deploys a holding site`, async () => {
      const sb = await makeSandbox();
      try {
        await seedLive(sb);
        await writeFile(path.join(sb.dist, "secret-page.html"), "OLD CONTENT");
        const r = await fetchAndBuild(sb, mock, id);
        assert.equal(r.fetch.code, 0, r.fetch.stderr);
        assert.match(r.fetch.stderr, /Every Outline share is withdrawn/);
        const cached = JSON.parse(await read(sb.cache, "content.json"));
        assert.equal(cached.withdrawn, true);
        assert.equal(cached.documents, undefined);
        assert.equal(r.build.code, 0, r.build.stderr);
        assert.match(r.build.stdout, /holding site/);
        const files = await listFiles(sb.dist);
        // no old content, no content pages, no media, no search index, no redirects
        assert.equal(files.includes("secret-page.html"), false);
        assert.deepEqual(files.filter((f) => /^(media|d|search)\//.test(f) || f.endsWith("search-index.json")), []);
        assert.ok(files.includes("index.html") && files.includes("404.html"));
        assert.match(await read(sb.dist, "index.html"), /The playbook is unavailable/);
        assert.match(await read(sb.dist, "index.html"), /name="robots" content="noindex/);
        assert.equal(await read(sb.dist, "robots.txt"), "User-agent: *\nDisallow: /\n");
        const info = JSON.parse(await read(sb.dist, "build-info.json"));
        assert.equal(info.withdrawn, true);
        assert.equal(info.pages, 0);
        assert.deepEqual(JSON.parse(await read(sb.dist, "paths.json")).docs, {});
      } finally {
        await sb.cleanup();
      }
    });
  }

  for (const [name, id] of [
    ["401 authentication_required", "status-401"],
    ["404 with an unknown error id", "status-404-other"],
    ["403 with an unknown error id", "status-403-other"],
    ["404 with an HTML body (proxy page)", "status-404-html"],
  ]) {
    test(`${name} is an ordinary failure: non-zero exit, no holding site, dist/ untouched`, { timeout: 60_000 }, async () => {
      const sb = await makeSandbox();
      try {
        await seedLive(sb);
        const f = await node(sb, "fetch.mjs", outlineEnv(mock, id));
        assert.notEqual(f.code, 0, f.stdout);
        assert.match(f.stderr, /FETCH FAILED/);
        assert.equal(await exists(path.join(sb.cache, "content.json")), false);
        assert.equal(await read(sb.dist, "index.html"), "LIVE SITE");
      } finally {
        await sb.cleanup();
      }
    });
  }

  test("alert=true on the first withdrawn build, alert=false and deploy=false on the next while the holding site is live", async () => {
    const sb = await makeSandbox();
    const m = await startMock();
    try {
      const out1 = path.join(sb.dir, "out1.txt");
      const env1 = outlineEnv(m, "status-404", { GITHUB_OUTPUT: out1, PREVIOUS_SITE_URL: `${m.origin}/prev` });
      assert.equal((await node(sb, "fetch.mjs", env1)).code, 0);
      assert.equal((await node(sb, "build.mjs", env1)).code, 0);
      const o1 = await read(out1);
      assert.match(o1, /^alert=true$/m);
      assert.match(o1, /^deploy=true$/m);
      // the live site is now the holding page
      m.setPrevious({ buildInfo: await read(sb.dist, "build-info.json"), paths: await read(sb.dist, "paths.json") });
      const out2 = path.join(sb.dir, "out2.txt");
      const env2 = outlineEnv(m, "status-404", { GITHUB_OUTPUT: out2, PREVIOUS_SITE_URL: `${m.origin}/prev` });
      assert.equal((await node(sb, "fetch.mjs", env2)).code, 0);
      assert.equal((await node(sb, "build.mjs", env2)).code, 0);
      const o2 = await read(out2);
      assert.match(o2, /^alert=false$/m);
      assert.match(o2, /^withdrawn=true$/m);
      assert.match(o2, /^deploy=false$/m);
      // a manual run still redeploys the holding site
      const out3 = path.join(sb.dir, "out3.txt");
      assert.equal((await node(sb, "build.mjs", { ...env2, GITHUB_OUTPUT: out3, FORCE_DEPLOY: "1" })).code, 0);
      assert.match(await read(out3), /^deploy=true$/m);
    } finally {
      await m.close();
      await sb.cleanup();
    }
  });

  test("normal builds report alert=false", async () => {
    const sb = await makeSandbox();
    try {
      const out = path.join(sb.dir, "out.txt");
      const r = await fetchAndBuild(sb, mock, shareId, { GITHUB_OUTPUT: out });
      assert.equal(r.build.code, 0);
      assert.match(await read(out), /^alert=false$/m);
    } finally {
      await sb.cleanup();
    }
  });

  test("GITHUB_OUTPUT gets withdrawn=true and deploy=true", async () => {
    const sb = await makeSandbox();
    try {
      const out = path.join(sb.dir, "gh-output.txt");
      const env = outlineEnv(mock, "status-404", { GITHUB_OUTPUT: out });
      assert.equal((await node(sb, "fetch.mjs", env)).code, 0);
      assert.equal((await node(sb, "build.mjs", env)).code, 0);
      const o = await read(out);
      assert.match(o, /^withdrawn=true$/m);
      assert.match(o, /^deploy=true$/m);
      assert.match(o, /^pages=0$/m);
    } finally {
      await sb.cleanup();
    }
  });

  test("a 5xx (not a revocation) is not treated as a takedown: fails and leaves dist/ alone", { timeout: 60_000 }, async () => {
    const sb = await makeSandbox();
    try {
      await seedLive(sb);
      const m = await startMock({ overrides: { "always-500": { shareId: "always-500", forceStatus: 500, collection: { name: "x" }, docs: [] } } });
      try {
        const f = await node(sb, "fetch.mjs", outlineEnv(m, "always-500"));
        assert.notEqual(f.code, 0);
        assert.equal(await read(sb.dist, "index.html"), "LIVE SITE");
        assert.equal(await exists(path.join(sb.cache, "content.json")), false);
      } finally {
        await m.close();
      }
    } finally {
      await sb.cleanup();
    }
  });

  test("a withdrawn site is replaced by real content when the share returns", async () => {
    const sb = await makeSandbox();
    try {
      assert.equal((await fetchAndBuild(sb, mock, "status-404")).build.code, 0);
      const ok = await fetchAndBuild(sb, mock, shareId);
      assert.equal(ok.build.code, 0);
      assert.equal(JSON.parse(await read(sb.dist, "build-info.json")).withdrawn, false);
    } finally {
      await sb.cleanup();
    }
  });
});

describe("failure safety: build", () => {
  test("build without a cache exits non-zero and leaves dist/ alone", async () => {
    const sb = await makeSandbox();
    try {
      await mkdir(sb.dist, { recursive: true });
      await writeFile(path.join(sb.dist, "index.html"), "LIVE SITE");
      const b = await node(sb, "build.mjs", {});
      assert.notEqual(b.code, 0);
      assert.equal(await read(sb.dist, "index.html"), "LIVE SITE");
    } finally {
      await sb.cleanup();
    }
  });

  test("build refuses a cache with fewer pages than minPages and leaves dist/ alone", async () => {
    const sb = await makeSandbox();
    try {
      const env = outlineEnv(mock, "tiny-share", { MIN_PAGES: "1" });
      assert.equal((await node(sb, "fetch.mjs", env)).code, 0); // 2 docs, floor 1: ok
      await mkdir(sb.dist, { recursive: true });
      await writeFile(path.join(sb.dist, "index.html"), "LIVE SITE");
      const b = await node(sb, "build.mjs", { MIN_PAGES: "3" });
      assert.notEqual(b.code, 0);
      assert.match(b.stderr, /Only 2 pages; minimum is 3/);
      assert.equal(await read(sb.dist, "index.html"), "LIVE SITE");
    } finally {
      await sb.cleanup();
    }
  });

  test("dist.old: the swap leaves no dist.old behind and clears one left by a crashed run", async () => {
    const sb = await makeSandbox();
    try {
      await mkdir(path.join(sb.dir, "dist.old"), { recursive: true });
      await writeFile(path.join(sb.dir, "dist.old", "junk.html"), "JUNK");
      await seedLive(sb);
      const r = await fetchAndBuild(sb, mock, shareId);
      assert.equal(r.build.code, 0, r.build.stderr);
      assert.equal(await exists(path.join(sb.dir, "dist.old")), false);
      assert.equal(await exists(path.join(sb.dir, "dist.tmp")), false);
      assert.match(await read(sb.dist, "index.html"), /Sample Playbook/);
    } finally {
      await sb.cleanup();
    }
  });

  test("a successful rebuild replaces dist/ (no stale pages survive)", async () => {
    const sb = await makeSandbox();
    try {
      assert.equal((await fetchAndBuild(sb, mock, shareId)).build.code, 0);
      await writeFile(path.join(sb.dist, "stale.html"), "stale");
      assert.equal((await node(sb, "build.mjs", outlineEnv(mock, shareId))).code, 0);
      assert.equal(await exists(path.join(sb.dist, "stale.html")), false);
    } finally {
      await sb.cleanup();
    }
  });

  test("a build that crashes part-way leaves the previous dist/ intact", async () => {
    // Sandbox whose node_modules has markdown-it but no fonts.
    const sb = await makeSandbox({ nodeModules: false });
    try {
      const { symlink, mkdir: mk } = await import("node:fs/promises");
      const { REPO } = await import("./helpers.mjs");
      await mk(path.join(sb.dir, "node_modules"), { recursive: true });
      for (const n of ["markdown-it", "markdown-it-container", "argparse", "entities", "linkify-it", "mdurl", "punycode.js", "uc.micro"]) {
        await symlink(path.join(REPO, "node_modules", n), path.join(sb.dir, "node_modules", n));
      }
      assert.equal((await node(sb, "fetch.mjs", outlineEnv(mock, shareId))).code, 0);
      await mk(sb.dist, { recursive: true });
      await writeFile(path.join(sb.dist, "index.html"), "LIVE SITE");
      const b = await node(sb, "build.mjs", outlineEnv(mock, shareId));
      assert.notEqual(b.code, 0, "build should fail without fonts");
      assert.equal(await read(sb.dist, "index.html"), "LIVE SITE");
    } finally {
      await sb.cleanup();
    }
  });
});

describe("failure safety: media", () => {
  test("a failing or disallowed media download does not fail the build", async () => {
    const sb = await makeSandbox();
    try {
      const r = await fetchAndBuild(sb, mock, shareId);
      assert.equal(r.fetch.code, 0);
      assert.match(r.fetch.stderr + r.fetch.stdout, /media type not allowed \(image\/svg\+xml\)/);
      assert.match(r.fetch.stderr + r.fetch.stdout, /media 404/);
    } finally {
      await sb.cleanup();
    }
  });

  test("an http outlineBaseUrl is refused unless OUTLINE_ALLOW_HTTP=1", async () => {
    const sb = await makeSandbox();
    try {
      await seedLive(sb);
      const f = await node(sb, "fetch.mjs", { OUTLINE_BASE_URL: mock.origin, OUTLINE_SHARE_ID: shareId });
      assert.notEqual(f.code, 0);
      assert.match(f.stderr, /must be https/);
      assert.equal(await read(sb.dist, "index.html"), "LIVE SITE");
    } finally {
      await sb.cleanup();
    }
  });
});
