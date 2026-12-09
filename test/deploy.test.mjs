import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { checkShrink, contentHash, decideDeploy } from "../scripts/build.mjs";

const H = 3600_000;
const now = Date.parse("2026-12-09T12:00:00Z");
const ago = (ms) => new Date(now - ms).toISOString();

describe("contentHash", () => {
  const c = { shareId: "s", fetchedAt: "2026-01-01T00:00:00Z", documents: [{ id: "a", text: "x" }] };
  test("is a stable sha-256 hex string", () => assert.match(contentHash(c, null), /^[0-9a-f]{64}$/));
  test("ignores fetchedAt", () => assert.equal(contentHash(c, "abc"), contentHash({ ...c, fetchedAt: "2030-01-01T00:00:00Z" }, "abc")));
  test("changes when any text changes", () => assert.notEqual(contentHash(c, null), contentHash({ ...c, documents: [{ id: "a", text: "y" }] }, null)));
  test("changes with the commit, so a code change always redeploys", () => assert.notEqual(contentHash(c, "a1"), contentHash(c, "b2")));
  test("null and missing commit hash alike", () => assert.equal(contentHash(c, null), contentHash(c, undefined)));
});

describe("decideDeploy", () => {
  const prev = (over = {}) => ({ contentHash: "h", builtAt: ago(1 * H), ...over });
  test("withdrawn always deploys", () => assert.deepEqual(decideDeploy({ prev: prev(), hash: "h", withdrawn: true, now }), { deploy: true, reason: "content withdrawn" }));
  test("force deploys even when unchanged", () => assert.equal(decideDeploy({ prev: prev(), hash: "h", force: true, now }).deploy, true));
  test("no previous build-info deploys", () => assert.equal(decideDeploy({ prev: null, hash: "h", now }).deploy, true));
  test("changed hash deploys", () => assert.match(decideDeploy({ prev: prev(), hash: "new", now }).reason, /content changed/));
  test("same hash and recent build does not deploy", () => assert.deepEqual(decideDeploy({ prev: prev(), hash: "h", now }), { deploy: false, reason: "content unchanged" }));
  test("heartbeat: 11h59m old does not deploy", () => assert.equal(decideDeploy({ prev: prev({ builtAt: ago(12 * H - 60_000) }), hash: "h", now }).deploy, false));
  test("heartbeat: exactly 12h old deploys", () => assert.match(decideDeploy({ prev: prev({ builtAt: ago(12 * H) }), hash: "h", now }).reason, /older than 12h/));
  test("heartbeat: 13h old deploys", () => assert.equal(decideDeploy({ prev: prev({ builtAt: ago(13 * H) }), hash: "h", now }).deploy, true));
  test("unparseable or missing builtAt deploys (fails safe)", () => {
    assert.equal(decideDeploy({ prev: prev({ builtAt: "garbage" }), hash: "h", now }).deploy, true);
    assert.equal(decideDeploy({ prev: { contentHash: "h" }, hash: "h", now }).deploy, true);
  });
  test("a build-info time in the future counts as recent", () => assert.equal(decideDeploy({ prev: prev({ builtAt: ago(-5 * H) }), hash: "h", now }).deploy, false));
});

describe("checkShrink (fails if pages fall by more than 30%)", () => {
  const run = (prevPages, pages, allow = false) => () => checkShrink({ prevPages, pages, allow });
  test("10 to 7 (exactly 30%) passes", () => assert.doesNotThrow(run(10, 7)));
  test("10 to 6 fails", () => assert.throws(run(10, 6), /fell from 10 to 6.*ALLOW_SHRINK/));
  test("100 to 70 passes, 100 to 69 fails", () => {
    assert.doesNotThrow(run(100, 70));
    assert.throws(run(100, 69), /Page count fell/);
  });
  test("20 to 14 passes, 20 to 13 fails", () => {
    assert.doesNotThrow(run(20, 14));
    assert.throws(run(20, 13));
  });
  test("growth and no change pass", () => {
    assert.doesNotThrow(run(10, 10));
    assert.doesNotThrow(run(10, 50));
  });
  test("allow flag turns the failure into a warning", () => assert.doesNotThrow(run(100, 5, true)));
  test("no usable previous count is ignored", () => {
    for (const p of [0, -1, NaN, undefined, Infinity]) assert.doesNotThrow(run(p, 1), String(p));
  });
  test("going to zero from a real count fails", () => assert.throws(run(10, 0)));
});
