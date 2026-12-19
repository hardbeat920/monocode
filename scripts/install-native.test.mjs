import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { translateWindowsArgs } from "./install-native.mjs";
import {
  MANAGE_PATH_PS1,
  MONOCODE_CMD,
  MONOCODE_SH,
} from "./windows-cli-shims.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));

test("translateWindowsArgs converts Unix-style install flags to PowerShell parameters", () => {
  assert.deepEqual(
    translateWindowsArgs([
      "--pull",
      "--relaunch",
      "--dest",
      "C:\\Apps\\Monocode Native",
      "--no-cli",
      "--remote",
      "upstream",
      "--branch",
      "dev",
      "--profile",
      "native-dev",
      "--jobs",
      "6",
      "--skip-build",
      "--defer-swap-pid",
      "1234",
    ]),
    [
      "-Pull",
      "-Relaunch",
      "-Dest",
      "C:\\Apps\\Monocode Native",
      "-NoPath",
      "-Remote",
      "upstream",
      "-Branch",
      "dev",
      "-Profile",
      "native-dev",
      "-Jobs",
      "6",
      "-SkipBuild",
      "-DeferSwapPid",
      "1234",
    ],
  );
  assert.deepEqual(translateWindowsArgs(["--no-pull", "--no-relaunch"]), [
    "-NoPull",
    "-NoRelaunch",
  ]);
  assert.throws(() => translateWindowsArgs(["--dest"]), /Missing value/);
  assert.throws(() => translateWindowsArgs(["--bogus"]), /Unknown option/);
});

test("Windows CLI shims, local installer script, and NSIS template stay aligned", async () => {
  assert.ok(MONOCODE_CMD.includes('set "APP_EXE=%~dp0..\\monocode-gpui.exe"'));
  assert.ok(MONOCODE_CMD.includes('if /i "%FIRST%"=="update" goto run_sync'));
  assert.ok(MONOCODE_CMD.includes('start "" "%APP_EXE%" --cwd "%TARGET_PATH%"'));
  assert.ok(MONOCODE_SH.includes('app_exe="$script_dir/../monocode-gpui.exe"'));
  assert.ok(MONOCODE_SH.includes("cygpath -aw"));
  assert.ok(MANAGE_PATH_PS1.includes("DoNotExpandEnvironmentNames"));
  assert.ok(MANAGE_PATH_PS1.includes("SendMessageTimeout"));

  const ps1 = await readFile(
    join(root, "scripts/install-native-windows.ps1"),
    "utf8",
  );
  for (const required of [
    "MONOCODE_INSTALL_STAGE=pulling",
    "MONOCODE_INSTALL_STAGE=building",
    "MONOCODE_INSTALL_STAGE=bundling",
    "MONOCODE_INSTALL_STAGE=installing",
    "MONOCODE_INSTALL_STAGE=done",
    '{"app_id":"dev.usemono.gpui","kind":"nsis"}',
    "UTF8Encoding($false)",
    "-DeferSwapPid",
    "monocode-gpui.next.exe",
    "monocode-gpui.previous.exe",
    "manage-path.ps1",
  ]) {
    assert.ok(
      ps1.includes(required),
      `install-native-windows.ps1 missing expected token: ${required}`,
    );
  }

  const nsi = await readFile(join(root, "scripts/native-installer.nsi"), "utf8");
  for (const required of [
    "/NORELAUNCH",
    "/UPDATEPID=",
    'File /r "@STAGE@\\bin"',
    'manage-path.ps1" -Action Add',
    'manage-path.ps1" -Action Remove',
    'RMDir /r "$INSTDIR\\bin"',
    'Delete /REBOOTOK "$INSTDIR\\monocode-gpui.previous.exe"',
  ]) {
    assert.ok(
      nsi.includes(required),
      `native-installer.nsi missing expected token: ${required}`,
    );
  }
});
