#!/usr/bin/env node
// Writes SHA256SUMS for a release directory. LF endings, sorted basenames, no BOM.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const CHECKSUM_FILE = "SHA256SUMS";

export function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export function checksumFiles(dir, names) {
  if (Array.isArray(names) && names.length > 0) {
    return [...new Set(names)]
      .filter((name) => name !== CHECKSUM_FILE && !name.endsWith(".tmp"))
      .filter((name) => statSync(join(dir, name), { throwIfNoEntry: false })?.isFile())
      .sort((a, b) => a.localeCompare(b, "en"));
  }
  return readdirSync(dir)
    .filter((name) => name !== CHECKSUM_FILE && !name.endsWith(".tmp"))
    .filter((name) => statSync(join(dir, name)).isFile())
    .sort((a, b) => a.localeCompare(b, "en"));
}

export function formatChecksums(dir, names) {
  let text = "";
  for (const name of checksumFiles(dir, names)) {
    text += `${sha256File(join(dir, name))}  ${name}\n`;
  }
  if (!text) throw new Error(`no release files found in ${dir}`);
  return text;
}

export function writeChecksums(dir, names) {
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`checksum directory not found: ${dir}`);
  }
  const text = formatChecksums(dir, names);
  writeFileSync(join(dir, CHECKSUM_FILE), text, "utf8");
  return text;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.argv[2] ?? join(process.cwd(), "target", "release", "bundle", "nsis");
  try {
    const text = writeChecksums(dir);
    process.stderr.write(`checksums: wrote ${text.trim().split("\n").length} entries to ${join(dir, CHECKSUM_FILE)}\n`);
  } catch (error) {
    process.stderr.write(`checksums: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}
