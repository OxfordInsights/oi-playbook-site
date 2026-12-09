import { describe, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { startMock } from "./mock-outline.mjs";
import { exists, fetchAndBuild, makeSandbox, read } from "./helpers.mjs";
import * as playbook from "./fixtures/playbook.mjs";

const clone = () => structuredClone({ shareId: playbook.shareId, collection: playbook.collection, docs: playbook.docs });
function retitle(share, urlId, title) {
  const walk = (docs) => docs.forEach((d) => (d.urlId === urlId ? (d.title = title) : walk(d.children)));
  walk(share.docs);
  return share;
}
const redirectTarget = async (dist, p) => /<meta http-equiv="refresh" content="0; url=([^"]+)">/.exec(await read(dist, p, "index.html"))?.[1];

// Runs fetch + build once against a fresh mock, with the "previous site" served by that mock.
async function build({ share, previous = {}, env = {} }) {
  const mock = await startMock({ overrides: share ? { [playbook.shareId]: share } : {} });
  mock.setPrevious(previous);
  const sb = await makeSandbox();
  try {
    const out = path.join(sb.dir, "gh-output.txt");
    const r = await fetchAndBuild(sb, mock, playbook.shareId, { PREVIOUS_SITE_URL: `${mock.origin}/prev`, GITHUB_OUTPUT: out, ...env });
    const files = {};
    const get = async (...p) => (await exists(path.join(sb.dist, ...p))) ? read(sb.dist, ...p) : null;
    return {
      r,
      mock,
      dist: sb.dist,
      paths: r.build?.code === 0 ? JSON.parse(await get("paths.json")) : null,
      info: r.build?.code === 0 ? JSON.parse(await get("build-info.json")) : null,
      output: (await get("..", "gh-output.txt")) ?? "",
      cleanup: async () => (await mock.close(), await sb.cleanup()),
      files,
    };
  } catch (e) {
    await mock.close();
    await sb.cleanup();
    throw e;
  }
}

describe("stable URLs: /d/<urlId>/ and renamed pages", () => {
  test("first build (previous site answers 404): /d/<urlId>/ redirects exist, no aliases, previous site was asked", async () => {
    const b = await build({});
    try {
      assert.equal(b.r.build.code, 0, b.r.build.stderr);
      assert.ok(b.mock.calls.previous.includes("/prev/build-info.json"));
      assert.ok(b.mock.calls.previous.includes("/prev/paths.json"));
      assert.equal(await redirectTarget(b.dist, "d/PrOjLifeCy"), "/sample-playbook/how-we-deliver/project-lifecycle/");
      assert.equal(await redirectTarget(b.dist, "d/OvErV1ewAA"), "/sample-playbook/our-principles/working-in-the-open/overview/");
      for (const d of Object.values(b.paths.docs)) assert.deepEqual(d.aliases, []);
      assert.match(b.output, /^deploy=true$/m);
    } finally {
      await b.cleanup();
    }
  });

  test("no network lookup without PREVIOUS_SITE_URL or GITHUB_ACTIONS", async () => {
    const mock = await startMock();
    const sb = await makeSandbox();
    try {
      const r = await fetchAndBuild(sb, mock, playbook.shareId);
      assert.equal(r.build.code, 0);
      assert.deepEqual(mock.calls.previous, []);
    } finally {
      await mock.close();
      await sb.cleanup();
    }
  });

  let first;
  test("rename: old path (and the renamed page's child) redirect to the new path", async () => {
    first = await build({});
    const prevPaths = first.paths;
    await first.cleanup();
    const second = await build({
      share: retitle(clone(), "PrOjLifeCy", "Delivery stages"),
      previous: { paths: prevPaths, buildInfo: first.info },
    });
    try {
      assert.equal(second.r.build.code, 0, second.r.build.stderr);
      assert.equal(await redirectTarget(second.dist, "sample-playbook/how-we-deliver/project-lifecycle"), "/sample-playbook/how-we-deliver/delivery-stages/");
      assert.equal(
        await redirectTarget(second.dist, "sample-playbook/how-we-deliver/project-lifecycle/kick-off-checklist"),
        "/sample-playbook/how-we-deliver/delivery-stages/kick-off-checklist/"
      );
      assert.equal(await redirectTarget(second.dist, "d/PrOjLifeCy"), "/sample-playbook/how-we-deliver/delivery-stages/");
      assert.match(await read(second.dist, "sample-playbook/how-we-deliver/delivery-stages/index.html"), /<h1>Delivery stages<\/h1>/);
      assert.deepEqual(second.paths.docs.PrOjLifeCy.aliases, ["/sample-playbook/how-we-deliver/project-lifecycle/"]);
      assert.match(await read(second.dist, "sample-playbook/how-we-deliver/project-lifecycle/index.html"), /<title>Redirecting<\/title>/);
      // redirects never appear in the search index
      const idx = JSON.parse(await read(second.dist, "assets/search-index.json"));
      assert.equal(idx.length, 11);
      assert.ok(!idx.some((e) => e.u === "/sample-playbook/how-we-deliver/project-lifecycle/"));
      // chained rename below
      globalThis.__second = second.paths;
    } finally {
      await second.cleanup();
    }
  });

  test("chained rename keeps both old paths", async () => {
    const third = await build({
      share: retitle(clone(), "PrOjLifeCy", "Stages of delivery"),
      previous: { paths: globalThis.__second },
    });
    try {
      assert.equal(third.r.build.code, 0, third.r.build.stderr);
      assert.deepEqual(third.paths.docs.PrOjLifeCy.aliases.sort(), ["/sample-playbook/how-we-deliver/delivery-stages/", "/sample-playbook/how-we-deliver/project-lifecycle/"]);
      assert.equal(await redirectTarget(third.dist, "sample-playbook/how-we-deliver/project-lifecycle"), "/sample-playbook/how-we-deliver/stages-of-delivery/");
      assert.equal(await redirectTarget(third.dist, "sample-playbook/how-we-deliver/delivery-stages"), "/sample-playbook/how-we-deliver/stages-of-delivery/");
    } finally {
      await third.cleanup();
    }
  });

  test("an alias never overwrites a real page that now lives at that path", async () => {
    const prevPaths = { version: 1, docs: { PrOjLifeCy: { path: "/sample-playbook/glossary/", aliases: [] } } }; // glossary used to be here
    const b = await build({ previous: { paths: prevPaths } });
    try {
      assert.equal(b.r.build.code, 0);
      assert.match(await read(b.dist, "sample-playbook/glossary/index.html"), /<h1>Glossary<\/h1>/);
      assert.ok(!b.paths.docs.PrOjLifeCy.aliases.includes("/sample-playbook/glossary/"));
    } finally {
      await b.cleanup();
    }
  });

  test("hostile previous paths.json: unsafe paths, keys and reserved names are ignored", async () => {
    const evil = {
      version: 1,
      docs: {
        PrOjLifeCy: {
          path: "/x/",
          aliases: ["/../../etc/", "/a/../b/", "/Upper/", "//evil/", "/search/", "/media/", "/assets/", "/d/", "/ok-old/", "javascript:alert(1)", 42, null, "/a b/", "/x/<script>/"],
        },
        "../../escape": { path: "/zzz/", aliases: ["/pwn/"] },
      },
    };
    const b = await build({ previous: { paths: evil } });
    try {
      assert.equal(b.r.build.code, 0, b.r.build.stderr);
      assert.deepEqual(b.paths.docs.PrOjLifeCy.aliases.sort(), ["/ok-old/", "/x/"]);
      assert.equal(Object.keys(b.paths.docs).some((k) => k.includes("..")), false);
      assert.equal(await exists(path.join(b.dist, "pwn")), false);
      assert.equal(await exists(path.join(b.dist, "..", "pwn")), false);
      // reserved prefixes untouched: /search/ is still the search page, /d/ has only urlId dirs
      assert.match(await read(b.dist, "search/index.html"), /<h1>Search<\/h1>/);
    } finally {
      await b.cleanup();
    }
  });

  test("paths.json is not a JSON object: ignored", async () => {
    const b = await build({ previous: { paths: [1, 2, 3] } });
    try {
      assert.equal(b.r.build.code, 0, b.r.build.stderr);
    } finally {
      await b.cleanup();
    }
  });

  test("a failed lookup of the previous paths.json: exit 0, deploy=false, no paths.json in dist, history not wiped", async () => {
    const b = await build({ previous: { paths: "error" } });
    try {
      assert.equal(b.r.build.code, 0, b.r.build.stderr);
      assert.match(b.output, /^deploy=false$/m);
      assert.equal(await exists(path.join(b.dist, "paths.json")), false);
      assert.match(b.r.build.stderr, /paths\.json unreadable/);
    } finally {
      await b.cleanup();
    }
  });

  test("the same failure on a forced run (push or manual) throws instead of publishing without history", async () => {
    const b = await build({ previous: { paths: "error" }, env: { FORCE_DEPLOY: "1" } });
    try {
      assert.notEqual(b.r.build.code, 0);
      assert.match(b.r.build.stderr, /Could not read the live paths\.json/);
    } finally {
      await b.cleanup();
    }
  });

  test("an unreadable previous build-info.json: no deploy unless forced; a 404 (first deploy) still deploys", async () => {
    const plain = await build({ previous: { buildInfo: "error" } });
    const forced = await build({ previous: { buildInfo: "error" }, env: { FORCE_DEPLOY: "1" } });
    const first = await build({ previous: {} });
    try {
      assert.equal(plain.r.build.code, 0, plain.r.build.stderr);
      assert.match(plain.output, /^deploy=false$/m);
      assert.match(plain.r.build.stdout, /previous site unreadable/);
      assert.equal(forced.r.build.code, 0, forced.r.build.stderr);
      assert.match(forced.output, /^deploy=true$/m);
      assert.match(first.output, /^deploy=true$/m);
    } finally {
      await plain.cleanup();
      await forced.cleanup();
      await first.cleanup();
    }
  });
});

describe("shrink guard (live build, previous site served by the mock)", () => {
  const info = (pages, over = {}) => ({ pages, builtAt: new Date().toISOString(), contentHash: "old", withdrawn: false, ...over });

  test("previous 100 pages, now 10: build fails, no dist produced", async () => {
    const b = await build({ previous: { buildInfo: info(100) } });
    try {
      assert.notEqual(b.r.build.code, 0);
      assert.match(b.r.build.stderr, /Page count fell from 100 to 10/);
      assert.match(b.r.build.stderr, /ALLOW_SHRINK/);
      assert.equal(await exists(b.dist), false);
    } finally {
      await b.cleanup();
    }
  });

  test("ALLOW_SHRINK=1 lets it through with a warning", async () => {
    const b = await build({ previous: { buildInfo: info(100) }, env: { ALLOW_SHRINK: "1" } });
    try {
      assert.equal(b.r.build.code, 0, b.r.build.stderr);
      assert.match(b.r.build.stderr, /Allowed by ALLOW_SHRINK/);
    } finally {
      await b.cleanup();
    }
  });

  test("exactly 30% fewer (previous 14, now 10) passes; 15 fails", async () => {
    const ok = await build({ previous: { buildInfo: info(14) } });
    const bad = await build({ previous: { buildInfo: info(15) } });
    try {
      assert.equal(ok.r.build.code, 0, ok.r.build.stderr);
      assert.notEqual(bad.r.build.code, 0);
    } finally {
      await ok.cleanup();
      await bad.cleanup();
    }
  });

  test("a previous withdrawn holding site (0 pages) does not trigger the guard either way", async () => {
    const b = await build({ previous: { buildInfo: info(0, { withdrawn: true }) } });
    try {
      assert.equal(b.r.build.code, 0, b.r.build.stderr);
    } finally {
      await b.cleanup();
    }
  });

  test("withdrawal ignores the shrink guard and deploys the holding site", async () => {
    const mock = await startMock();
    mock.setPrevious({ buildInfo: info(100) });
    const sb = await makeSandbox();
    try {
      const r = await fetchAndBuild(sb, mock, "status-404", { PREVIOUS_SITE_URL: `${mock.origin}/prev` });
      assert.equal(r.build.code, 0, r.build.stderr);
    } finally {
      await mock.close();
      await sb.cleanup();
    }
  });
});

describe("deploy decision through the build (GITHUB_OUTPUT)", () => {
  test("unchanged content within 12h: deploy=false; forced: true; older than 12h: true; changed: true", async () => {
    const first = await build({});
    const same = { buildInfo: first.info, paths: first.paths };
    await first.cleanup();
    const run = async (previous, env = {}) => {
      const b = await build({ previous, env });
      const out = b.output;
      await b.cleanup();
      return out;
    };
    assert.match(await run(same), /^deploy=false$/m);
    assert.match(await run(same, { FORCE_DEPLOY: "1" }), /^deploy=true$/m);
    assert.match(await run({ ...same, buildInfo: { ...first.info, builtAt: new Date(Date.now() - 13 * 3600_000).toISOString() } }), /^deploy=true$/m);
    assert.match(await run({ ...same, buildInfo: { ...first.info, contentHash: "0".repeat(64) } }), /^deploy=true$/m);
    assert.match(await run({ ...same, buildInfo: { ...first.info } }, { GITHUB_SHA: "deadbeef" }), /^deploy=true$/m); // new commit
  });
});
