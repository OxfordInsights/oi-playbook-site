import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { writeFile } from "node:fs/promises";
import { startMock } from "./mock-outline.mjs";
import { fetchAndBuild, makeSandbox } from "./helpers.mjs";
import { shareId } from "./fixtures/playbook.mjs";
import { resolveFile } from "../scripts/serve.mjs";

// ROOT/dist of the real repo is what the imported resolveFile() is bound to.
const DIST = path.join(path.resolve(import.meta.dirname, ".."), "dist");

describe("serve.mjs resolveFile (path traversal)", () => {
  const inside = (f) => f === DIST || f?.startsWith(DIST + path.sep);
  test("normal paths map inside dist/", () => {
    assert.equal(resolveFile("/"), DIST);
    assert.equal(resolveFile("/a/b/"), path.join(DIST, "a", "b"));
    assert.equal(resolveFile("/media/x.png"), path.join(DIST, "media", "x.png"));
    assert.equal(resolveFile("/a%20b/c"), path.join(DIST, "a b", "c"));
  });
  for (const p of [
    "/../package.json",
    "/../../etc/passwd",
    "/a/../../package.json",
    "/%2e%2e/package.json",
    "/%2e%2e%2fpackage.json",
    "/..%2fpackage.json",
    "/a/%2e%2e/%2e%2e/package.json",
    "/%252e%252e/package.json",
    "/....//package.json",
    "//etc/passwd",
    "/./../package.json",
    "/..;/package.json",
    "/a/..%2F..%2Fpackage.json",
  ]) {
    test(`${p} never leaves dist/`, () => {
      const f = resolveFile(p);
      assert.ok(f === null || inside(f), `${p} -> ${f}`);
    });
  }
  for (const p of ["/a\\..\\..\\package.json", "/a%5c..%5cpackage.json", "/x%00.png", "/%00", "/%zz", "/%c0%ae%c0%ae/package.json"]) {
    test(`${JSON.stringify(p)} is rejected or contained`, () => {
      const f = resolveFile(p);
      assert.ok(f === null || inside(f), `${p} -> ${f}`);
    });
  }
  test("a sibling directory that shares the dist/ prefix is not treated as inside", () => {
    const f = resolveFile("/../dist-secret/x");
    assert.ok(f === null || inside(f), String(f));
  });
});

describe("serve.mjs over HTTP", () => {
  let mock, sb, child, port;
  const rawGet = (rawPath, method = "GET") =>
    new Promise((resolve, reject) => {
      const s = net.connect(port, "127.0.0.1", () => s.write(`${method} ${rawPath} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`));
      let data = "";
      s.on("data", (d) => (data += d));
      s.on("end", () => resolve({ status: Number(/^HTTP\/1\.1 (\d+)/.exec(data)?.[1]), headers: data.split("\r\n\r\n")[0], body: data.split("\r\n\r\n").slice(1).join("\r\n\r\n") }));
      s.on("error", reject);
    });

  before(async () => {
    mock = await startMock();
    sb = await makeSandbox();
    const r = await fetchAndBuild(sb, mock, shareId);
    assert.equal(r.build.code, 0, r.build.stderr);
    await writeFile(path.join(sb.dir, "SECRET.txt"), "TOP SECRET");
    await writeFile(path.join(sb.dir, "package.json"), '{"type":"module","secret":"TOP SECRET"}');
    port = 20000 + Math.floor(Math.random() * 20000);
    child = spawn(process.execPath, [path.join(sb.dir, "scripts", "serve.mjs")], { cwd: sb.dir, env: { PATH: process.env.PATH, PORT: String(port) } });
    await new Promise((res, rej) => {
      child.stdout.on("data", (d) => /Serving/.test(String(d)) && res());
      child.on("exit", (c) => rej(new Error("serve exited " + c)));
      setTimeout(() => rej(new Error("serve did not start")), 5000);
    });
  });
  after(async () => {
    child?.kill();
    await mock.close();
    await sb.cleanup();
  });

  test("serves pages, directories and assets with the right types and nosniff", async () => {
    const home = await rawGet("/");
    assert.equal(home.status, 200);
    assert.match(home.headers, /content-type: text\/html; charset=utf-8/i);
    assert.match(home.headers, /x-content-type-options: nosniff/i);
    assert.match((await rawGet("/sample-playbook/how-we-deliver/")).body, /<h1>How we deliver<\/h1>/);
    assert.match((await rawGet("/sample-playbook/how-we-deliver")).body, /<h1>How we deliver<\/h1>/);
    assert.match((await rawGet("/assets/site.css")).headers, /text\/css/i);
    assert.match((await rawGet("/assets/search-index.json")).headers, /application\/json/i);
    assert.match((await rawGet("/d/PrOjLifeCy/")).body, /Redirecting/);
  });

  test("missing paths give the 404 page with status 404", async () => {
    const r = await rawGet("/nope/");
    assert.equal(r.status, 404);
    assert.match(r.body, /Page not found/);
  });

  for (const p of ["/../SECRET.txt", "/../package.json", "/%2e%2e/SECRET.txt", "/..%2fSECRET.txt", "/a/../../SECRET.txt", "/%2e%2e%2f%2e%2e%2fSECRET.txt", "/..\\SECRET.txt", "/%5c..%5cSECRET.txt", "/%00/../SECRET.txt"]) {
    test(`raw request ${p} cannot read files outside dist/`, async () => {
      const r = await rawGet(p);
      assert.doesNotMatch(r.body, /TOP SECRET/);
      assert.ok([200, 400, 404].includes(r.status), String(r.status));
    });
  }

  test("only GET and HEAD are allowed; HEAD has no body", async () => {
    assert.equal((await rawGet("/", "POST")).status, 405);
    assert.equal((await rawGet("/", "DELETE")).status, 405);
    const h = await rawGet("/", "HEAD");
    assert.equal(h.status, 200);
    assert.equal(h.body, "");
  });

  test("it listens on loopback only", async () => {
    // connecting via another local address must fail
    const ip = (await import("node:os")).networkInterfaces();
    const other = Object.values(ip).flat().find((i) => i.family === "IPv4" && !i.internal)?.address;
    if (!other) return;
    await assert.rejects(
      new Promise((res, rej) => {
        const s = net.connect(port, other, () => res());
        s.on("error", rej);
      })
    );
  });
});
