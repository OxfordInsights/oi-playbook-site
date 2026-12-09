// Tiny mock of the Outline public-share API, for tests.
// Endpoints: POST /api/shares.info, POST /api/documents.info, GET /api/files.get
import http from "node:http";
import * as playbook from "./fixtures/playbook.mjs";
import * as hostile from "./fixtures/hostile.mjs";
import { PNG } from "./fixtures/playbook.mjs";

export const SHARES = {
  [playbook.shareId]: playbook,
  [hostile.shareId]: hostile,
  // Only two docs: fewer than the default minPages of 3.
  "tiny-share": {
    shareId: "tiny-share",
    collection: { name: "Tiny", urlId: "TinyColl01", description: "" },
    docs: playbook.docs.slice(0, 1).map((d) => ({ ...d, children: [] })).concat([{ ...playbook.docs[1], children: [] }]),
  },
  // Same as playbook, but the first shares.info call returns 500.
  "flaky-share": { ...playbook, shareId: "flaky-share", flaky: true },
  // Valid share with a collection that has no documents.
  "empty-share": { shareId: "empty-share", collection: { name: "Empty", urlId: "EmptyColl1", description: "" }, docs: [] },
  // Valid tree but one document 404s on documents.info.
  "halfgone-share": { ...playbook, shareId: "halfgone-share", missingDocId: playbook.docs[1].id },
  // Share whose responses lack `data`.
  "nodata-share": { shareId: "nodata-share", nodata: true, collection: { name: "x" }, docs: [] },
};

const walk = (docs, fn, parent = null) => docs.forEach((d) => (fn(d, parent), walk(d.children ?? [], fn, d)));

function sharedTree(share) {
  const node = (d) => ({
    id: d.id,
    title: d.title,
    url: `/s/${share.shareId ?? playbook.shareId}/doc/${d.slug}-${d.urlId}`,
    children: (d.children ?? []).map(node),
  });
  return { id: "col-" + share.collection.urlId, title: share.collection.name, url: "", children: share.docs.map(node) };
}

// Shares that answer with a fixed status, to test revocation handling.
// Outline's real revocation answers: 404 "not_found" and 403 "authorization_error". Anything else is an ordinary failure.
const ERR_IDS = { 401: "authentication_required", 403: "authorization_error", 404: "not_found" };
for (const status of [401, 403, 404]) SHARES[`status-${status}`] = { shareId: `status-${status}`, forceStatus: status, forceError: ERR_IDS[status], collection: { name: "x" }, docs: [] };
SHARES["status-404-other"] = { shareId: "status-404-other", forceStatus: 404, forceError: "not_a_known_id", collection: { name: "x" }, docs: [] };
SHARES["status-403-other"] = { shareId: "status-403-other", forceStatus: 403, forceError: "forbidden", collection: { name: "x" }, docs: [] };
SHARES["status-404-html"] = { shareId: "status-404-html", forceStatus: 404, forceBody: "<html>proxy says no</html>", collection: { name: "x" }, docs: [] };

// startMock({ overrides }) replaces or adds shares for one server instance.
// startMock().setPrevious({ buildInfo, paths }) serves the "previous site" at <origin>/prev/ for PREVIOUS_SITE_URL.
export async function startMock({ port = 0, overrides = {} } = {}) {
  const shares = { ...SHARES, ...overrides };
  const previous = { buildInfo: undefined, paths: undefined };
  const calls = { previous: [], sharesInfo: [], documentsInfo: [], files: [], badRequests: [] };
  const flakyHits = new Map();
  let origin = "";

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    const send = (status, body, type = "application/json") => {
      res.writeHead(status, { "content-type": type });
      res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
    };

    if (req.method === "GET" && url.pathname.startsWith("/prev/")) {
      calls.previous.push(url.pathname);
      const name = url.pathname.slice(6);
      const v = name === "build-info.json" ? previous.buildInfo : name === "paths.json" ? previous.paths : undefined;
      if (v === "error") return send(500, "boom", "text/plain");
      if (v === undefined) return send(404, "nope", "text/plain");
      return send(200, v);
    }

    if (req.method === "GET" && url.pathname === "/api/files.get") {
      const key = url.searchParams.get("key") ?? "";
      calls.files.push(key);
      if (key.startsWith("png")) return send(200, PNG, "image/png");
      if (key.startsWith("svg")) return send(200, '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script></svg>', "image/svg+xml");
      if (key.startsWith("pdf")) return send(200, "%PDF-1.4\n%sample\n", "application/pdf");
      if (key.startsWith("html")) return send(200, "<script>alert(1)</script>", "text/html");
      return send(404, { error: "not_found" });
    }

    if (req.method !== "POST") return send(405, { error: "method" });
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      let body;
      try {
        body = JSON.parse(raw || "{}");
      } catch {
        calls.badRequests.push(raw);
        return send(400, { error: "bad json" });
      }
      if (url.pathname === "/api/shares.info") {
        calls.sharesInfo.push(body.id);
        const share = shares[body.id];
        if (share?.forceStatus) return send(share.forceStatus, share.forceBody ?? { ok: false, error: share.forceError ?? "x" });
        if (!share) return send(404, { ok: false, error: "not_found", message: "Share not found" });
        if (share.flaky) {
          const n = (flakyHits.get(body.id) ?? 0) + 1;
          flakyHits.set(body.id, n);
          if (n === 1) return send(500, { ok: false, error: "internal_server_error" });
        }
        if (share.nodata) return send(200, { ok: true });
        return send(200, {
          data: {
            shares: [{ id: body.id, published: true, includeChildDocuments: true, showLastUpdated: true }],
            sharedTree: sharedTree({ ...share, shareId: body.id }),
            team: { name: "Sample team" },
            collection: { id: "col-" + share.collection.urlId, ...share.collection },
            document: null,
          },
        });
      }
      if (url.pathname === "/api/documents.info") {
        calls.documentsInfo.push({ id: body.id, shareId: body.shareId, apiVersion: req.headers["x-api-version"] ?? null });
        const share = shares[body.shareId];
        if (!share || !body.shareId) return send(403, { error: "authorization_error" });
        let found = null;
        walk(share.docs, (d) => {
          if (d.id === body.id || d.urlId === body.id) found = d;
        });
        if (!found || share.missingDocId === found.id) return send(404, { error: "not_found" });
        const data = {
          id: found.id,
          urlId: found.urlId,
          title: found.title,
          text: found.text.replaceAll("__PORT__", String(new URL(origin).port)),
          collectionId: "col-" + share.collection.urlId,
        };
        if (found.updatedAt) data.updatedAt = found.updatedAt;
        return send(200, { data });
      }
      return send(404, { error: "no such endpoint" });
    });
  });

  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin,
    port: server.address().port,
    calls,
    setPrevious: (p) => Object.assign(previous, p),
    close: () => new Promise((r) => (server.closeAllConnections?.(), server.close(r))),
  };
}

// `node test/mock-outline.mjs` runs it standalone.
if (import.meta.url === `file://${process.argv[1]}`) {
  const m = await startMock({ port: Number(process.env.PORT || 0) });
  console.log(`Mock Outline on ${m.origin}; shares: ${Object.keys(SHARES).join(", ")}`);
}
