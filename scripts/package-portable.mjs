#!/usr/bin/env node
// Packages the already-built Tauri app as a portable Windows ZIP. No installer,
// no registry writes, no admin rights. Data still lives in the normal app data
// directory so a portable copy and an installed copy share sessions.
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { writeZip } from "./zip.mjs";

export function portableFileName(version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`Invalid version '${version}'`);
  return `PulseCode-${version}-portable.zip`;
}

export function portableReadme(version) {
  return `PulseCode ${version} — Portable (Windows x64)

Run PulseCode.exe. There is no installer, no registry write, and no admin
rights prompt required. Keep this folder together: PulseCode.exe needs the
companion-dist folder beside it.

Requirements
- Windows 10 or Windows 11, x64.
- Microsoft Edge WebView2 Runtime. Current Windows builds include it; if the
  app does not start, install the Evergreen Runtime from Microsoft.

Command line
- The public CLI is included at bin\\pulsecode-cli.exe.
  Add bin to PATH or call the shim: bin\\pulsecode.cmd status
  Example: bin\\pulsecode.cmd sessions list

Data and reset
- Sessions, settings and the database live in:
  %APPDATA%\\com.pulsecode.desktop
- WebView browser storage lives in:
  %LOCALAPPDATA%\\com.pulsecode.desktop
- Delete those folders while PulseCode is closed to reset the app. This also
  deletes local sessions and settings.

Signing
- This portable build is not Authenticode-signed. Windows SmartScreen may show
  an "Unknown publisher" warning on first launch. Compare the file against
  SHA256SUMS published with the release before you run it.

Updates
- In-app updates install the standard per-user NSIS build. A portable copy is
  not updated in place; download a newer portable ZIP when you want to replace
  it.
`;
}

function collectFiles(dir, prefix) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const path = join(dir, entry.name);
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...collectFiles(path, name));
    else if (entry.isFile()) files.push({ path, name });
  }
  return files;
}

/** All portable files, in sorted archive order. */
export function portableEntries({ root = process.cwd(), appDir, version } = {}) {
  const release = resolve(appDir ?? join(root, "target", "release"));
  const app = join(release, "PulseCode.exe");
  if (!existsSync(app)) throw new Error(`portable app not found: ${app}`);
  const companion = join(release, "companion-dist");
  if (!existsSync(join(companion, "index.html"))) {
    throw new Error(`web companion bundle not found: ${companion}`);
  }

  const entries = [];
  entries.push({ name: "PulseCode.exe", data: readFileSync(app) });
  for (const daemon of ["pulsecode-daemon.exe", "monocode-daemon.exe"]) {
    const path = join(release, daemon);
    if (existsSync(path)) entries.push({ name: daemon, data: readFileSync(path) });
  }
  const cli = join(release, "pulsecode-cli.exe");
  if (existsSync(cli)) {
    entries.push({ name: "bin/pulsecode-cli.exe", data: readFileSync(cli) });
    entries.push({
      name: "bin/pulsecode.cmd",
      data: '@echo off\r\n"%~dp0pulsecode-cli.exe" %*\r\n',
    });
  }
  for (const file of collectFiles(companion, "companion-dist")) {
    entries.push({ name: file.name, data: readFileSync(file.path) });
  }
  for (const file of ["LICENSE", "NOTICE"]) {
    const path = join(root, file);
    if (existsSync(path) && statSync(path).isFile()) {
      entries.push({ name: file, data: readFileSync(path) });
    }
  }
  entries.push({ name: "README-portable.txt", data: portableReadme(version) });
  return entries.sort((a, b) => a.name.localeCompare(b.name, "en"));
}

/** Writes the portable ZIP and returns its path, entry count and size. */
export function packagePortable({
  root = process.cwd(),
  appDir,
  outFile,
  version,
} = {}) {
  if (!version) throw new Error("version is required");
  const target = resolve(outFile ?? join(root, "target", "release", "bundle", "nsis", portableFileName(version)));
  mkdirSync(dirname(target), { recursive: true });
  const entries = portableEntries({ root, appDir, version });
  writeZip(target, entries);
  return { path: target, entries: entries.length, bytes: statSync(target).size };
}

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (!flag.startsWith("--")) throw new Error(`Unexpected argument '${flag}'`);
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`${flag} needs a value`);
    args[flag.slice(2)] = value;
    index += 1;
  }
  return args;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const version =
      args.version ?? JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")).version;
    const outFile = args.out
      ? resolve(args.out)
      : resolve(args["out-dir"] ?? join(process.cwd(), "target", "release", "bundle", "nsis"), portableFileName(version));
    const result = packagePortable({
      appDir: args["app-dir"],
      outFile,
      version,
    });
    process.stderr.write(
      `portable: wrote ${result.path} (${result.entries} files, ${result.bytes} bytes)\n`,
    );
  } catch (error) {
    process.stderr.write(`portable: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}
