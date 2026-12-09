// Runs inside a sandbox copy of the repo (see media.test.mjs). Replaces global fetch with a scripted
// router, calls localiseMedia() from the real scripts/fetch.mjs, and prints a JSON report.
// Env: HARNESS = JSON { markdown, routes: { "<url>": { status, headers, body: {b64}|{text}|{chunk,size,count} } } }
import { mkdir, readdir } from "node:fs/promises";

const { markdown, routes, dns = {} } = JSON.parse(process.env.HARNESS);
const lookups = [];
const calls = [];
let pulls = 0;

globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  calls.push({ url, redirect: init.redirect ?? null });
  const r = routes[url];
  if (!r) return new Response("not found", { status: 404 });
  const headers = new Headers(r.headers ?? {});
  let body = null;
  if (r.body?.b64) body = Buffer.from(r.body.b64, "base64");
  else if (r.body?.pngPad) body = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(r.body.pngPad, 1)]);
  else if (r.body?.text !== undefined) body = r.body.text;
  else if (r.body?.chunk) {
    const chunk = new Uint8Array(r.body.size).fill(r.body.chunk);
    let n = 0;
    body = new ReadableStream({
      pull(ctrl) {
        pulls++;
        if (n++ >= (r.body.count ?? Infinity)) return ctrl.close();
        ctrl.enqueue(chunk);
      },
    });
  }
  return new Response(body, { status: r.status ?? 200, headers });
};

const { localiseMedia, setResolver } = await import("./scripts/fetch.mjs");
// Default: every name resolves to a public address. dns: { host: [addr, ...] | "fail" } overrides.
setResolver(async (host) => {
  lookups.push(host);
  if (dns[host] === "fail") throw new Error("ENOTFOUND");
  return (dns[host] ?? ["93.184.216.34"]).map((address) => ({ address }));
});
await mkdir(new URL("./.cache/media", import.meta.url), { recursive: true });
const out = await localiseMedia(markdown, "harness");
const files = await readdir(new URL("./.cache/media", import.meta.url));
console.log(JSON.stringify({ out, files, calls, pulls, lookups }));
