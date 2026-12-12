#!/usr/bin/env node
// Antigravity PreToolUse hook for run_command. Reads hook JSON on stdin, writes a decision JSON.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Returns a deny reason, or null when the command is fine. */
export function evaluateCommand(commandLine) {
  const text = String(commandLine ?? "");
  const segments = text.split(/&&|\|\||[;|\r\n]/);
  for (const raw of segments) {
    const seg = raw.trim().toLowerCase();
    if (!seg) continue;

    if (/\bgit\b/.test(seg)) {
      if (/\bgit\b[^]*\b(push|commit)\b[^]*--no-verify\b/.test(seg) || /\bgit\b[^]*\bcommit\b[^]*\s-n(?:\s|$)/.test(seg)) {
        return "--no-verify is forbidden: the pre-push gate must run (see AGENTS.md).";
      }
      if (
        /\bgit\b[^]*-c\s*["']?core\.hookspath\b/.test(seg) ||
        (/\bgit\s+config\b[^]*core\.hookspath\b/.test(seg) && !/--(get|list)\b/.test(seg))
      ) {
        return "Changing core.hooksPath is forbidden: hooks must stay at .githooks (see AGENTS.md).";
      }
    }

    if (/\bgh\b[^]*\brelease\b/.test(seg)) {
      const explicitNonDraft = /--draft(?:=|\s+)(?:false|0)\b/.test(seg);
      if (/\brelease\s+create\b/.test(seg) && (!/--draft\b/.test(seg) || explicitNonDraft)) {
        return "gh release create must use --draft. Publish only via: node scripts/publish-release.mjs <X.Y.Z>";
      }
      if (/\brelease\s+edit\b/.test(seg) && (explicitNonDraft || /--latest\b/.test(seg))) {
        return "Publishing a release directly is forbidden. Use: node scripts/publish-release.mjs <X.Y.Z>";
      }
    }
  }
  return null;
}

async function main() {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  let decision = { decision: "allow" };
  try {
    const payload = JSON.parse(input.replace(/^\uFEFF/, "") || "{}");
    const args = payload.toolCall?.args ?? {};
    const reason = evaluateCommand(args.CommandLine ?? args.commandLine ?? "");
    if (reason) decision = { decision: "deny", reason };
  } catch (e) {
    console.error(`agent-push-guard: ${e.message}`);
  }
  process.stdout.write(JSON.stringify(decision));
}

function isMainEntry() {
  if (!process.argv[1]) return false;
  const self = resolve(fileURLToPath(import.meta.url));
  const invoked = resolve(process.argv[1]);
  return process.platform === "win32"
    ? self.toLowerCase() === invoked.toLowerCase()
    : self === invoked;
}

if (isMainEntry()) await main();
