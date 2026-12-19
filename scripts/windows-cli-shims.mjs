// Shared Windows CLI shims and User PATH management helper.
// Used by both NSIS packaging (scripts/package-native.mjs) and local builds.

export const MONOCODE_CMD = [
  "@echo off",
  "setlocal",
  'set "APP_EXE=%~dp0..\\monocode-gpui.exe"',
  'if not exist "%APP_EXE%" (',
  "  echo Monocode Native executable not found at: %APP_EXE% 1>&2",
  "  exit /b 1",
  ")",
  'set "FIRST=%~1"',
  'if "%FIRST%"=="" (',
  '  start "" "%APP_EXE%"',
  "  exit /b 0",
  ")",
  'if /i "%FIRST%"=="version" goto run_sync',
  'if /i "%FIRST%"=="check-update" goto run_sync',
  'if /i "%FIRST%"=="update" goto run_sync',
  'if /i "%FIRST%"=="app" goto run_sync',
  'if /i "%FIRST%"=="app-mcp" goto run_sync',
  'if /i "%FIRST%"=="visual" goto run_sync',
  'if /i "%FIRST%"=="visual-mcp" goto run_sync',
  'if "%FIRST%"=="-V" goto run_sync',
  'if /i "%FIRST%"=="--version" goto run_sync',
  'if "%FIRST%"=="-h" goto run_sync',
  'if /i "%FIRST%"=="--help" goto run_sync',
  'if /i "%FIRST%"=="--check-data" goto run_sync',
  "",
  "for %%A in (%*) do (",
  '  if /i "%%~A"=="--check-data" goto run_sync',
  '  if /i "%%~A"=="--dev-data" goto run_sync',
  '  if /i "%%~A"=="--monocode-data" goto run_sync',
  '  if /i "%%~A"=="--monocode-db" goto run_sync',
  '  if /i "%%~A"=="--fixture" goto run_sync',
  '  if /i "%%~A"=="--chat-fixture" goto run_sync',
  '  if /i "%%~A"=="--visual-fixture" goto run_sync',
  '  if /i "%%~A"=="-h" goto run_sync',
  '  if /i "%%~A"=="--help" goto run_sync',
  '  if "%%~A"=="-V" goto run_sync',
  '  if /i "%%~A"=="--version" goto run_sync',
  ")",
  "",
  'if "%~2"=="" if not "%FIRST:~0,1%"=="-" (',
  '  set "RAW_TARGET=%~1"',
  "  goto launch_cwd",
  ")",
  'if /i "%~1"=="--cwd" if not "%~2"=="" if "%~3"=="" (',
  '  set "RAW_TARGET=%~2"',
  "  goto launch_cwd",
  ")",
  "",
  'start "" "%APP_EXE%" %*',
  "exit /b 0",
  "",
  ":launch_cwd",
  'for %%I in ("%RAW_TARGET%") do set "TARGET_PATH=%%~fI"',
  'start "" "%APP_EXE%" --cwd "%TARGET_PATH%"',
  "exit /b 0",
  "",
  ":run_sync",
  '"%APP_EXE%" %*',
  "exit /b %ERRORLEVEL%",
  "",
].join("\r\n");

export const MONOCODE_SH = `#!/usr/bin/env sh
set -eu

script_dir="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
app_exe="$script_dir/../monocode-gpui.exe"

if [ ! -f "$app_exe" ]; then
  echo "Monocode Native executable not found at: $app_exe" >&2
  exit 1
fi

case "\${1:-}" in
  version|check-update|update|app|app-mcp|visual|visual-mcp|-V|--version|-h|--help)
    exec "$app_exe" "$@"
    ;;
esac

for arg in "$@"; do
  case "$arg" in
    --check-data|--dev-data|--monocode-data|--monocode-db|--fixture|--chat-fixture|--visual-fixture|-h|--help|-V|--version)
      exec "$app_exe" "$@"
      ;;
  esac
done

to_win_path() {
  if command -v cygpath >/dev/null 2>&1; then
    cygpath -aw "$1"
  else
    printf '%s' "$1"
  fi
}

if [ "$#" -eq 0 ]; then
  "$app_exe" >/dev/null 2>&1 &
  exit 0
fi

if [ "$#" -eq 1 ] && [ "\${1#-}" = "$1" ]; then
  target_path="$(to_win_path "$1")"
  "$app_exe" --cwd "$target_path" >/dev/null 2>&1 &
  exit 0
fi

if [ "$#" -eq 2 ] && [ "$1" = "--cwd" ]; then
  target_path="$(to_win_path "$2")"
  "$app_exe" --cwd "$target_path" >/dev/null 2>&1 &
  exit 0
fi

"$app_exe" "$@" >/dev/null 2>&1 &
`;

// Safely edits HKCU\Environment\Path without 1024-char truncation and while
// preserving REG_EXPAND_SZ entries (e.g. %USERPROFILE%). Compatible with
// Windows PowerShell 5.1 and PowerShell 7+.
export const MANAGE_PATH_PS1 = [
  "param(",
  '  [Parameter(Mandatory = $true)][ValidateSet("Add", "Remove")][string]$Action,',
  "  [Parameter(Mandatory = $true)][string]$Entry",
  ")",
  '$ErrorActionPreference = "Stop"',
  "",
  "function Normalize-PathEntry([string]$Value) {",
  '  return $Value.Trim().Trim(\'"\').TrimEnd(\'\\\', \'/\')',
  "}",
  "",
  "$target = Normalize-PathEntry $Entry",
  "if ([string]::IsNullOrWhiteSpace($target)) { exit 0 }",
  "",
  '$regKey = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey("Environment", $true)',
  "if ($null -eq $regKey) {",
  '  $regKey = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey("Environment")',
  "}",
  "",
  "try {",
  '  $currentRaw = $regKey.GetValue("Path", "", [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)',
  '  if ($null -eq $currentRaw) { $currentRaw = "" }',
  "  $parts = @()",
  '  foreach ($segment in ($currentRaw -split ";")) {',
  "    $trimmed = $segment.Trim()",
  "    if (-not [string]::IsNullOrWhiteSpace($trimmed)) {",
  "      $parts += $trimmed",
  "    }",
  "  }",
  "",
  "  $filtered = @()",
  "  foreach ($part in $parts) {",
  "    if ((Normalize-PathEntry $part).ToLowerInvariant() -ne $target.ToLowerInvariant()) {",
  "      $filtered += $part",
  "    }",
  "  }",
  "",
  '  if ($Action -eq "Add") {',
  "    $updated = @($filtered + $target)",
  "  } else {",
  "    $updated = $filtered",
  "  }",
  "",
  '  $newRaw = ($updated -join ";")',
  "  if ($newRaw -ne $currentRaw) {",
  '    $valueKind = [Microsoft.Win32.RegistryValueKind]::ExpandString',
  '    $regKey.SetValue("Path", $newRaw, $valueKind)',
  "    try {",
  '      $sig = \'[DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Auto)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);\'',
  '      $win32 = Add-Type -MemberDefinition $sig -Name "MonocodeEnvBroadcast" -Namespace "MonocodeNative" -PassThru -ErrorAction SilentlyContinue',
  "      if ($null -ne $win32) {",
  "        $result = [UIntPtr]::Zero",
  '        [void]$win32::SendMessageTimeout([IntPtr]0xffff, 0x001A, [UIntPtr]::Zero, "Environment", 0x0002, 5000, [ref]$result)',
  "      }",
  "    } catch {}",
  "  }",
  "} finally {",
  "  $regKey.Dispose()",
  "}",
  "",
].join("\r\n");
