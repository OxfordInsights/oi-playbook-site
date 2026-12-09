import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// Environment variables override the file, so CI can point at a test server
// without editing config.
export function loadConfig() {
  const file = JSON.parse(readFileSync(path.join(ROOT, "site.config.json"), "utf8"));
  return {
    ...file,
    outlineBaseUrl: process.env.OUTLINE_BASE_URL || file.outlineBaseUrl,
    shareId: process.env.OUTLINE_SHARE_ID || file.shareId,
    siteUrl: (process.env.SITE_URL || file.siteUrl).replace(/\/$/, ""),
    minPages: Number(process.env.MIN_PAGES || file.minPages || 1),
  };
}

// Writes a step output for GitHub Actions. Outside Actions this does nothing.
export function setOutput(name, value) {
  const file = process.env.GITHUB_OUTPUT;
  if (!file) return;
  const text = String(value);
  if (/[\r\n]/.test(text)) throw new Error(`Output ${name} must be a single line`);
  appendFileSync(file, `${name}=${text}\n`);
}

// Adds Markdown to the run summary page in Actions. Outside Actions this does nothing.
export function summary(markdown) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file) appendFileSync(file, `${markdown}\n`);
}
