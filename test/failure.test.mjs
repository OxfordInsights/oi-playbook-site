import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { startMock } from "./mock-outline.mjs";
import { exists, fetchAndBuild, makeSandbox, node, outlineEnv, read } from "./helpers.mjs";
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
    ["unknown share id (404)", "no-such-share", {}],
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
    const sb = await makeSandbox();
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

  test("a build that crashes part-way leaves the previous dist/ intact", {
    todo: "BUG: build.mjs deletes dist/ before rendering; a mid-build error (here: missing font) leaves a partial or empty dist/",
  }, async () => {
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

  test("plain http media is refused unless OUTLINE_ALLOW_HTTP=1", async () => {
    const sb = await makeSandbox();
    try {
      // Without the flag the (http) mock's images are skipped. Metadata still loads over http
      // because the API call itself has no scheme check.
      const env = { OUTLINE_BASE_URL: mock.origin, OUTLINE_SHARE_ID: shareId };
      const f = await node(sb, "fetch.mjs", env);
      assert.equal(f.code, 0, f.stderr);
      const b = await node(sb, "build.mjs", env);
      assert.equal(b.code, 0, b.stderr);
      assert.equal(await exists(path.join(sb.dist, "media")), true); // dir exists (empty)
      const { listFiles } = await import("./helpers.mjs");
      assert.deepEqual(await listFiles(path.join(sb.dist, "media")), []);
    } finally {
      await sb.cleanup();
    }
  });
});
