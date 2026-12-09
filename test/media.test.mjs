import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { REPO, makeSandbox } from "./helpers.mjs";
import { PNG } from "./fixtures/playbook.mjs";
import { isAttachmentUrl, sniffMedia, splitCode } from "../scripts/fetch.mjs";

const run = promisify(execFile);
const BASE = "https://outline.example.test"; // https and public-looking: the real (non-test) code path
const png = { b64: PNG.toString("base64") };
const ok = (type, body) => ({ status: 200, headers: { "content-type": type }, body });
const redirect = (to, status = 302) => ({ status, headers: { location: to } });

async function harness(markdown, routes, env = {}, dns = {}) {
  const sb = await makeSandbox();
  try {
    await copyFile(path.join(REPO, "test", "media-harness.mjs"), path.join(sb.dir, "media-harness.mjs"));
    const { stdout, stderr } = await run(process.execPath, [path.join(sb.dir, "media-harness.mjs")], {
      cwd: sb.dir,
      env: { PATH: process.env.PATH, OUTLINE_BASE_URL: BASE, OUTLINE_SHARE_ID: "x", HARNESS: JSON.stringify({ markdown, routes, dns }), ...env },
      timeout: 60_000,
    });
    return { ...JSON.parse(stdout), stderr };
  } finally {
    await sb.cleanup();
  }
}
const img = (u) => `![alt](${u})`;
const FILE = `${BASE}/api/files.get?key=a&sig=1`;

describe("media: redirects", () => {
  test("a 3-hop chain to a PNG is followed (redirect handled by hand, never automatically)", async () => {
    const r = await harness(img("/api/files.get?key=a&sig=1"), {
      [FILE]: redirect("https://cdn1.example.test/a"),
      "https://cdn1.example.test/a": redirect("https://cdn2.example.test/b"),
      "https://cdn2.example.test/b": redirect("https://cdn3.example.test/c"),
      "https://cdn3.example.test/c": ok("image/png", png),
    });
    assert.match(r.out, /^!\[alt\]\(media:[0-9a-f]{20}\.png\)$/);
    assert.equal(r.files.length, 1);
    assert.ok(r.calls.every((c) => c.redirect === "manual"));
  });

  test("a 4th redirect is dropped and the image removed", async () => {
    const r = await harness(img("/api/files.get?key=a&sig=1"), {
      [FILE]: redirect("https://c1.example.test/"),
      "https://c1.example.test/": redirect("https://c2.example.test/"),
      "https://c2.example.test/": redirect("https://c3.example.test/"),
      "https://c3.example.test/": redirect("https://c4.example.test/"),
      "https://c4.example.test/": ok("image/png", png),
    });
    assert.equal(r.out, "");
    assert.deepEqual(r.files, []);
    assert.ok(!r.calls.some((c) => c.url.includes("c4.example")), "must not request the 4th target");
    assert.match(r.stderr, /more than 3 redirects/);
  });

  test("redirect loop ends", async () => {
    const r = await harness(img("/api/files.get?key=a&sig=1"), { [FILE]: redirect(FILE) });
    assert.equal(r.out, "");
    assert.ok(r.calls.length <= 4);
  });

  for (const [name, target] of [
    ["plain http", "http://cdn.example.test/a.png"],
    ["loopback", "https://127.0.0.1/a.png"],
    ["localhost", "https://localhost/a.png"],
    ["cloud metadata", "https://169.254.169.254/latest/meta-data/"],
    ["RFC 1918 10/8", "https://10.1.2.3/a.png"],
    ["RFC 1918 172.16/12", "https://172.20.0.1/a.png"],
    ["RFC 1918 192.168/16", "https://192.168.1.1/a.png"],
    ["IPv6 loopback", "https://[::1]/a.png"],
    ["IPv6 unique local", "https://[fd00::1]/a.png"],
    ["IPv4-mapped IPv6", "https://[::ffff:127.0.0.1]/a.png"],
    [".internal name", "https://metadata.google.internal/a.png"],
    [".local name", "https://printer.local/a.png"],
    ["decimal IP", "https://2130706433/a.png"],
    ["hex IP", "https://0x7f.0.0.1/a.png"],
    ["credentials in URL", "https://user:pw@cdn.example.test/a.png"],
    ["file scheme", "file:///etc/passwd"],
  ]) {
    test(`redirect to ${name} is dropped without a request`, async () => {
      const r = await harness(img("/api/files.get?key=a&sig=1"), { [FILE]: redirect(target), [target]: ok("image/png", png) });
      assert.equal(r.out, "", target);
      assert.deepEqual(r.files, []);
      assert.ok(!r.calls.some((c) => c.url === target || c.url.startsWith(target.replace(/\/$/, ""))), `requested ${target}: ${JSON.stringify(r.calls)}`);
    });
  }

  test("an image written directly with a private or http URL is also not fetched", async () => {
    const md = [img("http://cdn.example.test/a.png"), img("https://10.0.0.1/a.png"), img("https://localhost:8080/x.png"), img("ftp://x.test/a.png")].join("\n");
    const r = await harness(md, {});
    assert.equal(r.out.trim(), "");
    assert.deepEqual(r.calls, []);
  });

  test("a public name that resolves to a private address is dropped, before any request", async () => {
    for (const addrs of [["10.0.0.5"], ["169.254.169.254"], ["127.0.0.1"], ["168.63.129.16"], ["::1"], ["93.184.216.34", "10.0.0.5"], []]) {
      const r = await harness(img("https://images.example.org/p.png"), { "https://images.example.org/p.png": ok("image/png", png) }, {}, { "images.example.org": addrs });
      assert.equal(r.out, "", JSON.stringify(addrs));
      assert.deepEqual(r.calls, [], JSON.stringify(addrs));
      assert.deepEqual(r.lookups, ["images.example.org"]);
    }
  });

  test("a DNS failure drops the image without a request", async () => {
    const r = await harness(img("https://images.example.org/p.png"), { "https://images.example.org/p.png": ok("image/png", png) }, {}, { "images.example.org": "fail" });
    assert.equal(r.out, "");
    assert.deepEqual(r.calls, []);
    assert.match(r.stderr, /dns lookup failed/);
  });

  test("DNS is checked again for every redirect hop", async () => {
    const r = await harness(img("/api/files.get?key=a&sig=1"), {
      [FILE]: redirect("https://cdn.example.test/a"),
      "https://cdn.example.test/a": ok("image/png", png),
    }, {}, { "cdn.example.test": ["10.9.9.9"] });
    assert.equal(r.out, "");
    assert.ok(!r.calls.some((c) => c.url.includes("cdn.example.test")));
    assert.deepEqual(r.lookups, ["outline.example.test", "cdn.example.test"]);
  });

  test("literal public IP needs no DNS lookup; literal private IP is dropped", async () => {
    const r = await harness(`${img("https://93.184.216.34/a.png")}${img("https://[2606:4700:4700::1111]/b.png")}${img("https://10.1.1.1/c.png")}`, {
      "https://93.184.216.34/a.png": ok("image/png", png),
      "https://[2606:4700:4700::1111]/b.png": ok("image/png", png),
    });
    assert.equal((r.out.match(/media:/g) || []).length, 2);
    assert.deepEqual(r.lookups, []);
  });

  test("a public DNS name is allowed (control)", async () => {
    const r = await harness(img("https://images.example.org/p.png"), { "https://images.example.org/p.png": ok("image/png", png) });
    assert.match(r.out, /media:[0-9a-f]{20}\.png/);
  });
});

describe("media: size caps", () => {
  test("a body over the 15 MB cap is cut off while streaming (not read to the end)", async () => {
    const r = await harness(img("/api/files.get?key=a&sig=1"), {
      [FILE]: { status: 200, headers: { "content-type": "image/png" }, body: { chunk: 1, size: 1024 * 1024 } }, // endless 1 MB chunks, no content-length
    });
    assert.equal(r.out, "");
    assert.deepEqual(r.files, []);
    assert.ok(r.pulls >= 15 && r.pulls <= 20, `pulls=${r.pulls}`);
    assert.match(r.stderr, /too large/);
  });

  test("a declared Content-Length over the cap is refused before reading", async () => {
    const r = await harness(img("/api/files.get?key=a&sig=1"), {
      [FILE]: { status: 200, headers: { "content-type": "image/png", "content-length": String(20 * 1024 * 1024) }, body: { chunk: 1, size: 1024, count: 3 } },
    });
    assert.equal(r.out, "");
    assert.equal(r.pulls <= 1, true, `pulls=${r.pulls}`);
    assert.match(r.stderr, /too large/);
  });

  test("a body just under the cap is kept", async () => {
    const r = await harness(img("/api/files.get?key=a&sig=1"), { [FILE]: ok("image/png", { pngPad: 14 * 1024 * 1024 }) });
    assert.match(r.out, /media:[0-9a-f]{20}\.png/);
  });
});

describe("media: type is decided by content, not by the Content-Type header", () => {
  test("valid PNG with a wrong Content-Type (text/html, none, octet-stream) is kept as .png", async () => {
    for (const type of ["text/html", "application/octet-stream", ""]) {
      const r = await harness(img("/api/files.get?key=a&sig=1"), { [FILE]: ok(type, png) });
      assert.match(r.out, /\(media:[0-9a-f]{20}\.png\)/, `type ${JSON.stringify(type)}`);
    }
  });

  test("fake signatures are dropped even when the header says image/png", async () => {
    for (const [name, body] of [
      ["html", { text: "<html><script>alert(1)</script>" }],
      ["svg", { text: '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>' }],
      ["svg with xml prolog", { text: '<?xml version="1.0"?><svg/>' }],
      ["truncated PNG magic", { b64: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64") }],
      ["empty", { text: "" }],
      ["text that starts like a PDF without the dash", { text: "%PDF" }],
      ["zip without office parts", { b64: Buffer.from("PK\x03\x04plain.txt").toString("base64") }],
    ]) {
      const r = await harness(img("/api/files.get?key=a&sig=1"), { [FILE]: ok("image/png", body) });
      assert.equal(r.out, "", name);
      assert.deepEqual(r.files, [], name);
    }
  });

  test("an SVG served as image/svg+xml is dropped; a real PNG served as image/svg+xml is kept (content decides)", async () => {
    const svg = await harness(img("/api/files.get?key=a&sig=1"), { [FILE]: ok("image/svg+xml", { text: "<svg/>" }) });
    assert.equal(svg.out, "");
    const real = await harness(img("/api/files.get?key=a&sig=1"), { [FILE]: ok("image/svg+xml", png) });
    assert.match(real.out, /media:[0-9a-f]{20}\.png/);
  });

  test("HTTP error statuses are dropped", async () => {
    for (const status of [404, 403, 500]) {
      const r = await harness(img("/api/files.get?key=a&sig=1"), { [FILE]: { status, body: { text: "x" } } });
      assert.equal(r.out, "", String(status));
    }
  });

  test("identical bytes from different URLs share one file", async () => {
    const md = `${img("/api/files.get?key=a&sig=1")}\n${img("https://images.example.org/p.png")}`;
    const r = await harness(md, { [FILE]: ok("image/png", png), "https://images.example.org/p.png": ok("image/png", png) });
    assert.equal(r.files.length, 1);
  });

  test("sniffMedia recognises each allowed type and nothing else", () => {
    const b = (...a) => Buffer.from(a);
    assert.equal(sniffMedia(PNG), "png");
    assert.equal(sniffMedia(b(0xff, 0xd8, 0xff, 0xe0, 0, 0)), "jpg");
    assert.equal(sniffMedia(Buffer.from("GIF89a...")), "gif");
    assert.equal(sniffMedia(Buffer.from("GIF87a...")), "gif");
    assert.equal(sniffMedia(Buffer.concat([Buffer.from("RIFF"), b(1, 2, 3, 4), Buffer.from("WEBPVP8 ")])), "webp");
    assert.equal(sniffMedia(Buffer.concat([b(0, 0, 0, 0x20), Buffer.from("ftypavif")])), "avif");
    assert.equal(sniffMedia(Buffer.from("%PDF-1.7\n")), "pdf");
    assert.equal(sniffMedia(Buffer.concat([b(0x50, 0x4b, 3, 4), Buffer.from("....word/document.xml....")])), "docx");
    assert.equal(sniffMedia(Buffer.concat([b(0x50, 0x4b, 3, 4), Buffer.from("xl/workbook.xml")])), "xlsx");
    assert.equal(sniffMedia(Buffer.concat([b(0x50, 0x4b, 3, 4), Buffer.from("ppt/presentation.xml")])), "pptx");
    for (const bad of ["<svg/>", "<!doctype html>", "<?xml?>", "RIFF....WAVE", "", "MZ\x90\x00", "#!/bin/sh", "﻿<svg/>", "{\"a\":1}"]) assert.equal(sniffMedia(Buffer.from(bad)), null, JSON.stringify(bad));
    assert.equal(sniffMedia(Buffer.alloc(0)), null);
  });
});

describe("media: which links are downloaded", () => {
  test("isAttachmentUrl: Outline endpoints and signed Outline-host or object-storage links", () => {
    const yes = [
      "/api/files.get?key=a&sig=1",
      "/api/attachments.redirect?id=abc",
      "https://oxfordinsights.getoutline.com/api/files.get?key=a",
      "https://oxfordinsights.getoutline.com/files/x.pdf?sig=abc",
      "https://bucket.s3.eu-west-1.amazonaws.com/x/report.pdf?X-Amz-Signature=abc&X-Amz-Expires=3600",
      "https://storage.googleapis.com/b/o.pdf?X-Goog-Signature=abc",
      "https://acct.r2.cloudflarestorage.com/b/o.pdf?Signature=abc",
    ];
    const no = [
      "https://example.com/report.pdf",
      "https://example.com/report.pdf?sig=abc", // signed query on a foreign host
      "https://bucket.s3.amazonaws.com/x/report.pdf", // storage host, not signed
      "https://notamazonaws.com/x?X-Amz-Signature=1",
      "mailto:a@b.c",
      "#anchor",
      "/doc/slug-HoWdEL1ver",
    ];
    for (const u of yes) assert.equal(isAttachmentUrl(u), true, u);
    for (const u of no) assert.equal(isAttachmentUrl(u), false, u);
  });

  test("signed S3-style link is downloaded and rewritten as an attachment; plain links are untouched", async () => {
    const signed = "https://bucket.s3.eu-west-1.amazonaws.com/x/report.pdf?X-Amz-Signature=abc&X-Amz-Expires=3600";
    const md = `[Report](${signed}) and [home](https://example.com/page) and [plain pdf](https://example.com/a.pdf)`;
    const r = await harness(md, { [signed]: ok("application/octet-stream", { text: "%PDF-1.4\n" }) });
    assert.match(r.out, /^\[Report\]\(media:[0-9a-f]{20}\.pdf\) and \[home\]\(https:\/\/example\.com\/page\) and \[plain pdf\]\(https:\/\/example\.com\/a\.pdf\)$/);
    assert.equal(r.calls.length, 1);
    assert.ok(!r.out.includes("Signature"), "signature must not survive in the output");
  });

  test("a failed signed link keeps its text only, and the log never shows the query string", async () => {
    const signed = "https://bucket.s3.eu-west-1.amazonaws.com/x/report.pdf?X-Amz-Signature=SECRETSIG";
    const r = await harness(`See [Report](${signed}).`, { [signed]: { status: 403, body: { text: "denied" } } });
    assert.equal(r.out, "See Report.");
    assert.doesNotMatch(r.stderr, /SECRETSIG|X-Amz/);
  });

  test("image titles with sizes keep working", async () => {
    const r = await harness('![alt](/api/files.get?key=a&sig=1 " =300x200")', { [FILE]: ok("image/png", png) });
    assert.match(r.out, /^!\[alt\]\(media:[0-9a-f]{20}\.png " =300x200"\)$/);
  });
});

describe("media: code is left alone", () => {
  const IMG = "![x](/api/files.get?key=a&sig=1)";
  const routes = { [FILE]: ok("image/png", png) };

  test("inline code", async () => {
    const r = await harness(`Write \`${IMG}\` or \`\`${IMG}\`\` here, and a real one: ${IMG}`, routes);
    assert.ok(r.out.includes(`\`${IMG}\``));
    assert.ok(r.out.includes(`\`\`${IMG}\`\``));
    assert.match(r.out, /a real one: !\[x\]\(media:[0-9a-f]{20}\.png\)$/);
  });

  test("single-line fenced block, backticks and tildes", async () => {
    for (const fence of ["```", "~~~", "````"]) {
      const md = `${fence}\n${IMG}\n${fence}\n\nafter ${IMG}`;
      const r = await harness(md, routes);
      assert.ok(r.out.startsWith(`${fence}\n${IMG}\n${fence}`), fence);
      assert.match(r.out, /after !\[x\]\(media:[0-9a-f]{20}\.png\)$/, fence);
    }
  });

  test("fenced block with a language tag", async () => {
    const r = await harness(`\`\`\`markdown\n${IMG}\n\`\`\`\n`, routes);
    assert.ok(r.out.includes(IMG));
    assert.deepEqual(r.calls, []);
  });

  test("multi-line fenced block is left alone, and an image after it is still localised", async () => {
    const md = `\`\`\`\nline one\n${IMG}\nline three\n\`\`\`\n\nafter ${IMG}`;
    const r = await harness(md, routes);
    assert.ok(r.out.includes(`line one\n${IMG}\nline three`), r.out);
    assert.match(r.out, /after !\[x\]\(media:[0-9a-f]{20}\.png\)$/);
  });

  test("multi-line code containing a failing image is not edited", async () => {
    const md = `\`\`\`\nfirst\n![gone](/api/files.get?key=missing)\n\`\`\`\n`;
    const r = await harness(md, {});
    assert.ok(r.out.includes("![gone](/api/files.get?key=missing)"), r.out);
  });

  test("unclosed fence runs to the end; a longer closing fence closes; a shorter one does not", async () => {
    const un = await harness(`\`\`\`\nopen\n${IMG}`, routes);
    assert.ok(un.out.endsWith(IMG), "unclosed fence protects the rest");
    const longer = splitCode(`\`\`\`\nx\n\`\`\`\`\nafter`);
    assert.deepEqual(longer.map((p) => p.code), [true, false]);
    const shorter = splitCode(`\`\`\`\`\nx\n\`\`\`\nstill code\n\`\`\`\`\nafter`);
    assert.equal(shorter[0].text.includes("still code"), true);
  });

  test("splitCode: parts always rejoin to the original text", () => {
    for (const md of ["", "plain", "a `b` c", "```\nx\n```", "```\nunclosed\nmore", "~~~\n~~~\n", "``a`b``", "`a\nb`", "`", "```", "a\n\n```js\nx\n```\n\nb `c`\n"]) {
      assert.equal(splitCode(md).map((p) => p.text).join(""), md, JSON.stringify(md));
    }
  });

  test("splitCode does not blow up on pathological input", () => {
    const t = Date.now();
    splitCode("`a".repeat(30000));
    splitCode("`".repeat(30000) + "x");
    splitCode("``` \n".repeat(8000));
    splitCode("`" + "a\n".repeat(30000));
    assert.ok(Date.now() - t < 3000, `took ${Date.now() - t} ms`);
  });
});
