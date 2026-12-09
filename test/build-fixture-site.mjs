// Builds the sample playbook into test-results/site for the visual check.
import { cp, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { startMock } from "./mock-outline.mjs";
import { fetchAndBuild, makeSandbox, REPO } from "./helpers.mjs";
import { shareId } from "./fixtures/playbook.mjs";

// Three sections: the full sample playbook plus two small shares (one empty).
const small = (id, name, urlId, titles) => ({
  shareId: id,
  collection: { name, urlId, description: titles.length ? `Sample notes for ${name}.` : "" },
  docs: titles.map((t, i) => ({ id: `vis-${id}-${i}`, urlId: `Vis${id.slice(-3)}Doc${i}`.padEnd(10, "x").slice(0, 10), slug: t.toLowerCase().replace(/\W+/g, "-"), title: t, text: `Project notes: ${t}.\n`, children: [], updatedAt: "2026-11-20T10:00:00.000Z" })),
});
const mock = await startMock({ overrides: { "vis-two": small("vis-two", "Ways of working", "VisTwoColl", ["Weekly rhythm", "Retrospectives"]), "vis-three": small("vis-three", "Tools", "VisThrColl", []) } });
const sb = await makeSandbox();
try {
  const r = await fetchAndBuild(sb, mock, `${shareId},vis-two,vis-three`);
  if (r.fetch.code !== 0 || r.build?.code !== 0) {
    console.error(r.fetch.stderr, r.build?.stderr);
    process.exitCode = 1;
  } else {
    const out = path.join(REPO, "test-results", "site");
    await rm(out, { recursive: true, force: true });
    await mkdir(path.dirname(out), { recursive: true });
    await cp(sb.dist, out, { recursive: true });
    console.log(`Built sample site into ${out}`);
  }
} finally {
  await mock.close();
  await sb.cleanup();
}
