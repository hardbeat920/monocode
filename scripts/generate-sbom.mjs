#!/usr/bin/env node
// Generates a CycloneDX 1.5 SBOM from the npm and Cargo lockfiles.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

export const SBOM_TOOL_VERSION = "1.0.0";

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function npmPackageName(key) {
  const marker = "node_modules/";
  const index = key.lastIndexOf(marker);
  return index === -1 ? null : key.slice(index + marker.length);
}

function npmPurl(name, version) {
  if (name.startsWith("@")) {
    const [scope, pkg] = name.split("/");
    if (!scope || !pkg) return null;
    return `pkg:npm/${encodeURIComponent(scope)}/${encodeURIComponent(pkg)}@${version}`;
  }
  return `pkg:npm/${encodeURIComponent(name)}@${version}`;
}

export function npmComponents(lockPath) {
  if (!existsSync(lockPath)) throw new Error(`missing lockfile: ${lockPath}`);
  const lock = readJson(lockPath);
  const components = [];
  for (const [key, entry] of Object.entries(lock.packages ?? {})) {
    if (!key || !entry || entry.link === true || typeof entry.version !== "string") continue;
    const name = entry.name ?? npmPackageName(key);
    if (!name || name.startsWith("node_modules/")) continue;
    const purl = npmPurl(name, entry.version);
    if (!purl) continue;
    components.push({ type: "library", name, version: entry.version, purl });
  }
  return components;
}

export function cargoComponents(lockPath) {
  if (!existsSync(lockPath)) throw new Error(`missing lockfile: ${lockPath}`);
  const text = readFileSync(lockPath, "utf8");
  const components = [];
  for (const block of text.split("[[package]]").slice(1)) {
    const name = /^name\s*=\s*"([^"]+)"/m.exec(block)?.[1];
    const version = /^version\s*=\s*"([^"]+)"/m.exec(block)?.[1];
    if (!name || !version) continue;
    components.push({
      type: "library",
      name,
      version,
      purl: `pkg:cargo/${encodeURIComponent(name)}@${version}`,
    });
  }
  return components;
}

export function generateSbom({ root = process.cwd(), version } = {}) {
  if (!version) throw new Error("version is required");
  const components = [
    ...npmComponents(join(root, "package-lock.json")),
    ...npmComponents(join(root, "mobile", "package-lock.json")),
    ...cargoComponents(join(root, "Cargo.lock")),
  ];
  const unique = new Map(components.map((component) => [component.purl, component]));
  return {
    bomFormat: "CycloneDX",
    specVersion: "1.5",
    version: 1,
    metadata: {
      timestamp: new Date().toISOString(),
      tools: [{ vendor: "PulseCode", name: "generate-sbom", version: SBOM_TOOL_VERSION }],
      component: { type: "application", name: "pulsecode", version },
    },
    components: [...unique.values()].sort((a, b) => a.purl.localeCompare(b.purl, "en")),
  };
}

export function writeSbom(dir, version, root = process.cwd()) {
  const sbom = generateSbom({ root, version });
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `pulsecode-${version}.cdx.json`);
  writeFileSync(path, `${JSON.stringify(sbom, null, 2)}\n`, "utf8");
  return path;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.argv[2] ?? join(process.cwd(), "target", "release", "bundle", "nsis");
  const version = process.argv[3] ?? readJson(join(process.cwd(), "package.json")).version;
  try {
    const path = writeSbom(dir, version);
    process.stderr.write(`sbom: wrote ${path}\n`);
  } catch (error) {
    process.stderr.write(`sbom: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}
