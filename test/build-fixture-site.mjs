// Builds the sample playbook into test-results/site for the visual check.
import { cp, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { startMock } from "./mock-outline.mjs";
import { fetchAndBuild, makeSandbox, REPO } from "./helpers.mjs";
import { shareId } from "./fixtures/playbook.mjs";

const mock = await startMock();
const sb = await makeSandbox();
try {
  const r = await fetchAndBuild(sb, mock, shareId);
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
