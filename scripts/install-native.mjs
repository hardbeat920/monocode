#!/usr/bin/env node
// Cross-platform dispatcher for `npm run native:install` and `npm run native:install:local`.
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

export function translateWindowsArgs(argv) {
  const translated = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) {
        throw new Error(`Missing value for ${arg}`);
      }
      return argv[++i];
    };
    switch (arg) {
      case "--pull":
      case "-Pull":
        translated.push("-Pull");
        break;
      case "--no-pull":
      case "-NoPull":
        translated.push("-NoPull");
        break;
      case "--relaunch":
      case "-Relaunch":
        translated.push("-Relaunch");
        break;
      case "--no-relaunch":
      case "-NoRelaunch":
        translated.push("-NoRelaunch");
        break;
      case "--dest":
      case "-Dest":
        translated.push("-Dest", next());
        break;
      case "--no-cli":
      case "--no-path":
      case "-NoPath":
        translated.push("-NoPath");
        break;
      case "--no-shortcuts":
      case "-NoShortcuts":
        translated.push("-NoShortcuts");
        break;
      case "--remote":
      case "-Remote":
        translated.push("-Remote", next());
        break;
      case "--branch":
      case "-Branch":
        translated.push("-Branch", next());
        break;
      case "--profile":
      case "-Profile":
        translated.push("-Profile", next());
        break;
      case "--jobs":
      case "-Jobs":
        translated.push("-Jobs", next());
        break;
      case "--skip-build":
      case "-SkipBuild":
        translated.push("-SkipBuild");
        break;
      case "--defer-swap-pid":
      case "-DeferSwapPid":
        translated.push("-DeferSwapPid", next());
        break;
      case "-h":
      case "--help":
      case "-Help":
        translated.push("-Help");
        break;
      default:
        throw new Error(`Unknown option: ${arg}`);
    }
  }
  return translated;
}

function findPowerShell() {
  for (const candidate of ["pwsh", "powershell.exe", "powershell"]) {
    const probe = spawnSync(candidate, ["-NoProfile", "-Command", "$PSVersionTable.PSVersion.Major"], {
      stdio: "ignore",
    });
    if (!probe.error && probe.status === 0) {
      return candidate;
    }
  }
  return "powershell.exe";
}

function main() {
  const args = process.argv.slice(2);
  if (process.platform === "darwin") {
    const script = join(root, "scripts", "install-native-macos.sh");
    const result = spawnSync("bash", [script, ...args], {
      cwd: root,
      stdio: "inherit",
    });
    if (result.error) {
      console.error(result.error.message);
      process.exit(1);
    }
    process.exit(result.status ?? 1);
  }

  if (process.platform === "win32") {
    const script = join(root, "scripts", "install-native-windows.ps1");
    let psArgs;
    try {
      psArgs = translateWindowsArgs(args);
    } catch (error) {
      console.error(error.message);
      process.exit(2);
    }
    const result = spawnSync(
      findPowerShell(),
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        script,
        ...psArgs,
      ],
      { cwd: root, stdio: "inherit" },
    );
    if (result.error) {
      console.error(result.error.message);
      process.exit(1);
    }
    process.exit(result.status ?? 1);
  }

  console.error(
    `Monocode Native local installer is not implemented for ${process.platform}. Run \`npm run native:build\` instead.`,
  );
  process.exit(1);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main();
}
