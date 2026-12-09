import { execFile } from "node:child_process";
import { cp, mkdtemp, readdir, readFile, rm, symlink, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Copy the generator into a temp dir so tests never touch the real dist/ or .cache/.
// scripts/lib/config.mjs derives ROOT from its own location, so the copy is self-contained.
export async function makeSandbox({ config = {}, nodeModules = true } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "oi-pb-"));
  await cp(path.join(REPO, "scripts"), path.join(dir, "scripts"), { recursive: true });
  await cp(path.join(REPO, "src"), path.join(dir, "src"), { recursive: true });
  const cfg = JSON.parse(await readFile(path.join(REPO, "site.config.json"), "utf8"));
  const { writeFile } = await import("node:fs/promises");
  await writeFile(path.join(dir, "site.config.json"), JSON.stringify({ ...cfg, ...config }, null, 2));
  await writeFile(path.join(dir, "package.json"), JSON.stringify({ type: "module" }));
  if (nodeModules) await symlink(path.join(REPO, "node_modules"), path.join(dir, "node_modules"));
  return {
    dir,
    dist: path.join(dir, "dist"),
    cache: path.join(dir, ".cache"),
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}

export async function node(sandbox, script, env = {}) {
  try {
    const r = await run(process.execPath, [path.join(sandbox.dir, "scripts", script)], {
      cwd: sandbox.dir,
      env: { PATH: process.env.PATH, ...env },
      timeout: 120_000,
    });
    return { code: 0, stdout: r.stdout, stderr: r.stderr };
  } catch (err) {
    return { code: typeof err.code === "number" ? err.code : 1, stdout: err.stdout ?? "", stderr: err.stderr ?? "" };
  }
}

export const outlineEnv = (mock, shareId, extra = {}) => ({
  OUTLINE_BASE_URL: mock.origin,
  OUTLINE_SHARE_ID: shareId,
  OUTLINE_ALLOW_HTTP: "1",
  ...extra,
});

export async function fetchAndBuild(sandbox, mock, shareId, extra = {}) {
  const env = outlineEnv(mock, shareId, extra);
  const f = await node(sandbox, "fetch.mjs", env);
  if (f.code !== 0) return { fetch: f, build: null };
  const b = await node(sandbox, "build.mjs", env);
  return { fetch: f, build: b };
}

export async function listFiles(dir, base = dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listFiles(p, base)));
    else out.push(path.relative(base, p));
  }
  return out.sort();
}

export const exists = (p) => stat(p).then(() => true, () => false);
export const read = (...p) => readFile(path.join(...p), "utf8");
