#!/usr/bin/env node
// Bootstraps the Android upload keystore that mobile/plugins/with-release-signing.js requires.
//   node scripts/android-release-key.mjs --dry-run   (print the plan; write nothing)
//   node scripts/android-release-key.mjs             (generate ~/.pulsecode/upload.jks)
//
// The keystore lives outside the repository and the passwords only ever reach this
// terminal. Back the file up: the upload key cannot be replaced for an existing Play
// Store listing, and a lost keystore means no further uploads.
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const KEYSTORE_PATH = join(homedir(), ".pulsecode", "upload.jks");
export const KEY_ALIAS = "upload";
export const SECRETS = [
  "MONOCODE_UPLOAD_STORE_FILE",
  "MONOCODE_UPLOAD_STORE_PASSWORD",
  "MONOCODE_UPLOAD_KEY_ALIAS",
  "MONOCODE_UPLOAD_KEY_PASSWORD",
];
const VALIDITY_DAYS = 10000;
const KEY_SIZE = 2048;
const DNAME = "CN=PulseCode Upload, OU=Mobile, O=PulseCode, C=US";

/** keytool from JAVA_HOME when it is installed there, otherwise from PATH. */
function keytool(env = process.env) {
  const executable = process.platform === "win32" ? "keytool.exe" : "keytool";
  if (env.JAVA_HOME) {
    const fromHome = join(env.JAVA_HOME, "bin", executable);
    if (existsSync(fromHome)) return fromHome;
  }
  return executable;
}

/** True when `path` would land somewhere inside the repository working tree. */
export function insideRepo(path, root = ROOT) {
  const rel = relative(root, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

const shellQuote = (value) => `'${value.replace(/'/g, `'\\''`)}'`;

function fail(errors) {
  console.error("\nandroid-release-key: BLOCKED");
  for (const error of errors) console.error(`  - ${error}`);
  process.exit(1);
}

function keytoolArgs(storePassword, storeFile) {
  return [
    "-genkeypair",
    "-keystore",
    storeFile,
    "-storetype",
    "PKCS12",
    "-storepass",
    storePassword,
    "-keypass",
    storePassword,
    "-alias",
    KEY_ALIAS,
    "-keyalg",
    "RSA",
    "-keysize",
    String(KEY_SIZE),
    "-validity",
    String(VALIDITY_DAYS),
    "-dname",
    DNAME,
  ];
}

/** The four MONOCODE_UPLOAD_* values, as exports for the current shell. */
function printExports(storePassword) {
  console.log("\n# Upload signing environment for this shell");
  console.log(`export MONOCODE_UPLOAD_STORE_FILE=${shellQuote(KEYSTORE_PATH)}`);
  console.log(`export MONOCODE_UPLOAD_STORE_PASSWORD=${shellQuote(storePassword)}`);
  console.log(`export MONOCODE_UPLOAD_KEY_ALIAS=${shellQuote(KEY_ALIAS)}`);
  console.log(`export MONOCODE_UPLOAD_KEY_PASSWORD=${shellQuote(storePassword)}`);
}

/** The same values, as GitHub Actions secrets for CI. */
function printGhSecrets(storePassword) {
  console.log("\n# GitHub Actions secrets");
  console.log(`gh secret set MONOCODE_UPLOAD_STORE_FILE --body ${shellQuote(KEYSTORE_PATH)}`);
  console.log(`gh secret set MONOCODE_UPLOAD_STORE_PASSWORD --body ${shellQuote(storePassword)}`);
  console.log(`gh secret set MONOCODE_UPLOAD_KEY_ALIAS --body ${shellQuote(KEY_ALIAS)}`);
  console.log(`gh secret set MONOCODE_UPLOAD_KEY_PASSWORD --body ${shellQuote(storePassword)}`);
}

function main() {
  const args = process.argv.slice(2);
  const unknown = args.filter((arg) => arg !== "--dry-run");
  if (unknown.length) fail([`unknown argument: ${unknown.join(" ")}`, "usage: node scripts/android-release-key.mjs [--dry-run]"]);
  const dryRun = args.includes("--dry-run");

  console.log(`keystore: ${KEYSTORE_PATH} (alias ${KEY_ALIAS}, RSA ${KEY_SIZE}, ${VALIDITY_DAYS} days)`);
  console.log(`keytool:  ${keytool()}`);

  if (insideRepo(KEYSTORE_PATH)) {
    fail([`refusing to write the keystore inside the repository: ${KEYSTORE_PATH}`]);
  }

  if (existsSync(KEYSTORE_PATH)) {
    if (dryRun) {
      console.log("\nplan: keystore already exists, nothing would be generated");
      console.log("plan: existing files are never overwritten; move the file aside to start a new key");
      return;
    }
    fail([
      `a keystore already exists at ${KEYSTORE_PATH}`,
      "refusing to overwrite it: an upload key cannot be replaced for an existing Play listing",
      "move the existing file aside (and back it up) before generating a new one",
    ]);
  }

  if (dryRun) {
    console.log(`plan: ${keytool()} ${keytoolArgs("<generated>", KEYSTORE_PATH).join(" ")}`);
    console.log("\nplan: nothing was written (--dry-run); passwords are generated when the key is created");
    printExports("<generated>");
    printGhSecrets("<generated>");
    return;
  }

  const storePassword = randomBytes(24).toString("base64url");
  mkdirSync(dirname(KEYSTORE_PATH), { recursive: true });
  const result = spawnSync(keytool(), keytoolArgs(storePassword, KEYSTORE_PATH), { encoding: "utf8" });
  if (result.error) {
    fail([`keytool could not run (${result.error.message})`, "install a JDK and set JAVA_HOME, or put keytool on PATH"]);
  }
  if (result.status !== 0) {
    const detail = `${result.stderr || result.stdout || ""}`.trim().split("\n").slice(0, 3).join("\n");
    fail([`keytool failed (exit ${result.status})`, detail || "no output"]);
  }
  if (!existsSync(KEYSTORE_PATH)) fail(["keytool reported success but no keystore was written"]);

  console.log(`\nwrote ${KEYSTORE_PATH}`);
  printExports(storePassword);
  printGhSecrets(storePassword);
  console.log(
    "\n# Keep this file and the passwords safe and out of the repository.\n# Add it to Play App Signing once, then every future upload can reuse this key.",
  );
}

function isMainEntry() {
  if (!process.argv[1]) return false;
  const self = resolve(fileURLToPath(import.meta.url));
  const invoked = resolve(process.argv[1]);
  return process.platform === "win32" ? self.toLowerCase() === invoked.toLowerCase() : self === invoked;
}

if (isMainEntry()) main();
