<#
.SYNOPSIS
Build, stage, and atomically install Monocode Native on Windows.

.DESCRIPTION
Windows counterpart to scripts/install-native-macos.sh. Installs per-user under
%LOCALAPPDATA%\Programs\Monocode Native (no UAC required), writes native-install.json,
installs the `monocode` CLI shims onto User PATH, creates a Start Menu shortcut, and
performs a rollback-safe binary swap (inline or deferred for in-app updates).
#>
[CmdletBinding()]
param(
  [switch]$Pull,
  [switch]$NoPull,
  [switch]$Relaunch,
  [switch]$NoRelaunch,
  [int]$DeferSwapPid = 0,
  [string]$Dest = "",
  [switch]$NoPath,
  [switch]$NoShortcuts,
  [string]$Remote = "",
  [string]$Branch = "",
  [ValidateSet("release", "native-dev")]
  [string]$Profile = "release",
  [int]$Jobs = 0,
  [switch]$SkipBuild,
  [switch]$Help
)

$ErrorActionPreference = "Stop"

function Show-Usage {
  @'
Usage: pwsh -File scripts/install-native-windows.ps1 [options]

Options:
  -Pull                  Fetch and build the target remote branch from a clean temporary worktree
  -NoPull                Build the current HEAD without pulling (default)
  -Relaunch              Close any running Monocode Native from Dest and reopen after install
  -NoRelaunch            Leave relaunching to the caller (default)
  -DeferSwapPid <pid>    Stage files, spawn a detached swapper waiting for <pid> to exit, and return
  -Dest <path>           Install directory (default: %LOCALAPPDATA%\Programs\Monocode Native)
  -NoPath                Skip adding <Dest>\bin to User PATH
  -NoShortcuts           Skip creating the Start Menu shortcut
  -Remote <name>         Git remote for -Pull (default: origin)
  -Branch <name>         Git branch for -Pull (default: main)
  -Profile <name>        Cargo profile: release or native-dev (default: release)
  -Jobs <n>              Cargo parallel jobs (default: CPU count)
  -SkipBuild             Skip cargo build and install an existing binary
  -Help                  Show this help message
'@
}

if ($Help) {
  Show-Usage
  exit 0
}

$doPull = $Pull.IsPresent -and (-not $NoPull.IsPresent)
$doRelaunch = $Relaunch.IsPresent -and (-not $NoRelaunch.IsPresent)

if ([string]::IsNullOrWhiteSpace($Dest)) {
  if ([string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
    throw "LOCALAPPDATA is not set; pass -Dest explicitly."
  }
  $Dest = Join-Path $env:LOCALAPPDATA "Programs\Monocode Native"
}
$Dest = [System.IO.Path]::GetFullPath($Dest)

if ([string]::IsNullOrWhiteSpace($Remote)) {
  $Remote = if ($env:MONOCODE_NATIVE_GIT_REMOTE) { $env:MONOCODE_NATIVE_GIT_REMOTE } else { "origin" }
}
if ([string]::IsNullOrWhiteSpace($Branch)) {
  $Branch = if ($env:MONOCODE_NATIVE_GIT_BRANCH) { $env:MONOCODE_NATIVE_GIT_BRANCH } else { "main" }
}
if ($Jobs -le 0) {
  if ($env:CARGO_BUILD_JOBS -and ($env:CARGO_BUILD_JOBS -match '^\d+$')) {
    $Jobs = [int]$env:CARGO_BUILD_JOBS
  } else {
    $Jobs = [Math]::Max(2, [Environment]::ProcessorCount)
  }
}

# Ensure cargo and git are discoverable even when launched from the GUI app.
$extraPaths = @()
if ($env:USERPROFILE) {
  $extraPaths += (Join-Path $env:USERPROFILE ".cargo\bin")
}
if ($env:ProgramFiles) {
  $extraPaths += (Join-Path $env:ProgramFiles "Git\cmd")
  $extraPaths += (Join-Path $env:ProgramFiles "Git\bin")
}
if ($env:LOCALAPPDATA) {
  $extraPaths += (Join-Path $env:LOCALAPPDATA "Programs\Git\cmd")
}
$currentPathParts = @($env:PATH -split ";" | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
foreach ($p in $extraPaths) {
  if ((Test-Path -LiteralPath $p) -and -not ($currentPathParts | Where-Object { $_.TrimEnd('\').ToLowerInvariant() -eq $p.TrimEnd('\').ToLowerInvariant() })) {
    $currentPathParts += $p
  }
}
$env:PATH = $currentPathParts -join ";"

$repoRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot ".."))
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

function Write-Utf8NoBom([string]$Path, [string]$Content) {
  $dir = [System.IO.Path]::GetDirectoryName($Path)
  if ($dir -and -not (Test-Path -LiteralPath $dir)) {
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
  }
  [System.IO.File]::WriteAllText($Path, $Content, $utf8NoBom)
}

function Invoke-Checked([string]$FilePath, [string[]]$Arguments, [string]$WorkingDir = $repoRoot) {
  Push-Location $WorkingDir
  try {
    & $FilePath @Arguments
    if ($LASTEXITCODE -ne 0) {
      throw "$FilePath $($Arguments -join ' ') failed with exit code $LASTEXITCODE"
    }
  } finally {
    Pop-Location
  }
}

function Get-GitOutput([string]$RepoPath, [string[]]$GitArgs) {
  $prevPrompt = $env:GIT_TERMINAL_PROMPT
  $env:GIT_TERMINAL_PROMPT = "0"
  try {
    $out = & git -C $RepoPath @GitArgs 2>$null
    if ($LASTEXITCODE -ne 0) { return $null }
    if ($null -eq $out) { return "" }
    return (($out -join "`n").Trim())
  } finally {
    $env:GIT_TERMINAL_PROMPT = $prevPrompt
  }
}

function Get-PowerShellHost {
  $pwsh = Get-Command pwsh.exe -ErrorAction SilentlyContinue
  if ($null -ne $pwsh) { return $pwsh.Source }
  $winPs = Get-Command powershell.exe -ErrorAction SilentlyContinue
  if ($null -ne $winPs) { return $winPs.Source }
  return "powershell.exe"
}

function Get-CargoPackageVersion([string]$CargoTomlPath) {
  $lines = Get-Content -LiteralPath $CargoTomlPath -Encoding UTF8
  foreach ($line in $lines) {
    if ($line -match '^version\s*=\s*"([^"]+)"') {
      return $Matches[1]
    }
  }
  $inWorkspacePkg = $false
  foreach ($line in $lines) {
    if ($line -match '^\[workspace\.package\]') {
      $inWorkspacePkg = $true
      continue
    }
    if ($inWorkspacePkg -and $line -match '^\[') {
      $inWorkspacePkg = $false
    }
    if ($inWorkspacePkg -and $line -match '^version\s*=\s*"([^"]+)"') {
      return $Matches[1]
    }
  }
  return $null
}

$worktreeParent = $null
$worktreeDir = $null
$buildRoot = $repoRoot

try {
  if ($doPull) {
    Write-Output "MONOCODE_INSTALL_STAGE=pulling"
    $env:GIT_TERMINAL_PROMPT = "0"
    Invoke-Checked "git" @("-C", $repoRoot, "fetch", "--quiet", $Remote, $Branch) $repoRoot
    $targetRef = $null
    if ($null -ne (Get-GitOutput $repoRoot @("rev-parse", "--verify", "--quiet", "refs/remotes/$Remote/$Branch^{commit}"))) {
      $targetRef = "refs/remotes/$Remote/$Branch"
    } elseif ($null -ne (Get-GitOutput $repoRoot @("rev-parse", "--verify", "--quiet", "FETCH_HEAD^{commit}"))) {
      $targetRef = "FETCH_HEAD"
    } else {
      throw "Could not resolve commit for '$Remote/$Branch' after fetching."
    }
    $worktreeParent = Join-Path ([System.IO.Path]::GetTempPath()) ("monocode-install-worktree-" + [Guid]::NewGuid().ToString("N"))
    New-Item -ItemType Directory -Path $worktreeParent -Force | Out-Null
    $worktreeDir = Join-Path $worktreeParent "src"
    Invoke-Checked "git" @("-C", $repoRoot, "worktree", "add", "--quiet", "--detach", $worktreeDir, $targetRef) $repoRoot
    $buildRoot = $worktreeDir
  }

  $gitSha = Get-GitOutput $buildRoot @("rev-parse", "HEAD")
  if ($null -eq $gitSha) { $gitSha = "" }
  $gitShortSha = Get-GitOutput $buildRoot @("rev-parse", "--short=8", "HEAD")
  if ($null -eq $gitShortSha) { $gitShortSha = "" }

  $cargoToml = Join-Path $buildRoot "crates\monocode-gpui\Cargo.toml"
  $baseVersion = Get-CargoPackageVersion $cargoToml
  if ([string]::IsNullOrWhiteSpace($baseVersion)) {
    throw "Could not determine monocode-gpui version from $cargoToml"
  }

  if ([string]::IsNullOrWhiteSpace($env:MONOCODE_NATIVE_VERSION)) {
    $derivedVersion = $baseVersion
    if (-not $baseVersion.Contains("-")) {
      $forkDesc = Get-GitOutput $buildRoot @("describe", "--tags", "--long", "--match", "fork-v$baseVersion-*", "HEAD")
      if ($forkDesc) {
        $prefix = "fork-v$baseVersion-"
        if ($forkDesc.StartsWith($prefix)) {
          $tail = $forkDesc.Substring($prefix.Length)
          if ($tail -match '^([0-9]+)-([0-9]+)-g[0-9a-fA-F]+$') {
            $forkNum = $Matches[1]
            $forkDist = $Matches[2]
            if ($forkDist -eq "0") {
              $derivedVersion = "$baseVersion-fork.$forkNum"
            } else {
              $derivedVersion = "$baseVersion-fork.$forkNum.dev"
            }
          }
        }
      }
    }
    $env:MONOCODE_NATIVE_VERSION = $derivedVersion
  }

  $env:CARGO_BUILD_JOBS = "$Jobs"
  $env:MONOCODE_NATIVE_GIT_SHA = $gitSha
  $env:MONOCODE_NATIVE_GIT_SHORT_SHA = $gitShortSha
  $env:MONOCODE_NATIVE_REPO_ROOT = $repoRoot
  $env:MONOCODE_NATIVE_GIT_REMOTE = $Remote
  $env:MONOCODE_NATIVE_GIT_BRANCH = $Branch

  $targetDir = if ($env:CARGO_TARGET_DIR) {
    if ([System.IO.Path]::IsPathRooted($env:CARGO_TARGET_DIR)) { $env:CARGO_TARGET_DIR } else { Join-Path $repoRoot $env:CARGO_TARGET_DIR }
  } else {
    Join-Path $repoRoot "crates\monocode-gpui\target"
  }
  $targetDir = [System.IO.Path]::GetFullPath($targetDir)

  if (-not $SkipBuild) {
    Write-Output "MONOCODE_INSTALL_STAGE=building"
    $prevTargetDir = $env:CARGO_TARGET_DIR
    $prevRustFlags = $env:RUSTFLAGS
    $env:CARGO_TARGET_DIR = $targetDir
    if ($Profile -eq "release" -and [string]::IsNullOrWhiteSpace($env:RUSTFLAGS)) {
      $env:RUSTFLAGS = "-C target-feature=+crt-static"
    }
    try {
      $cargoArgs = @(
        "build",
        "--manifest-path", "crates/monocode-gpui/Cargo.toml",
        "--locked",
        "-p", "monocode-gpui"
      )
      if ($Profile -eq "release") {
        $cargoArgs += "--release"
      } else {
        $cargoArgs += @("--profile", "native-dev")
      }
      Invoke-Checked "cargo" $cargoArgs $buildRoot
    } finally {
      $env:CARGO_TARGET_DIR = $prevTargetDir
      $env:RUSTFLAGS = $prevRustFlags
    }
  }

  Write-Output "MONOCODE_INSTALL_STAGE=bundling"
  $sourceExe = Join-Path (Join-Path $targetDir $Profile) "monocode-gpui.exe"
  if (-not (Test-Path -LiteralPath $sourceExe)) {
    throw "Expected native executable was not produced: $sourceExe"
  }

  New-Item -ItemType Directory -Path $Dest -Force | Out-Null
  $binDir = Join-Path $Dest "bin"
  $licensesDir = Join-Path $Dest "licenses"
  New-Item -ItemType Directory -Path $binDir -Force | Out-Null
  New-Item -ItemType Directory -Path $licensesDir -Force | Out-Null

  $nextExe = Join-Path $Dest "monocode-gpui.next.exe"
  $targetExe = Join-Path $Dest "monocode-gpui.exe"
  $previousExe = Join-Path $Dest "monocode-gpui.previous.exe"
  Copy-Item -LiteralPath $sourceExe -Destination $nextExe -Force

  # Write native-install.json without BOM so monocode-core's Installation::detect() succeeds.
  Write-Utf8NoBom (Join-Path $Dest "native-install.json") '{"app_id":"dev.usemono.gpui","kind":"nsis"}'

  # Copy attribution & license notices.
  $licenseSources = @(
    @("LICENSE", "LICENSE"),
    @("NOTICE", "NOTICE"),
    @("docs\native\LICENSE-GPUI-APACHE", "LICENSE-GPUI-APACHE"),
    @("docs\native\LICENSE-MERMAID-MIT", "LICENSE-MERMAID-MIT"),
    @("crates\monocode-gpui\assets\hugeicons.LICENSE", "hugeicons.LICENSE"),
    @("crates\monocode-gpui\assets\dark-plus.LICENSE", "dark-plus.LICENSE"),
    @("crates\monocode-gpui\assets\native-editor.LICENSE.txt", "native-editor.LICENSE.txt"),
    @("crates\monocode-gpui\assets\material\LICENSE", "material-icons.LICENSE")
  )
  foreach ($pair in $licenseSources) {
    $src = Join-Path $buildRoot $pair[0]
    if (Test-Path -LiteralPath $src) {
      Copy-Item -LiteralPath $src -Destination (Join-Path $licensesDir $pair[1]) -Force
    }
  }

  # Install CLI shims (CMD/PowerShell + Git Bash) and User PATH helper.
  $monocodeCmd = @(
    '@echo off',
    'setlocal',
    'set "APP_EXE=%~dp0..\monocode-gpui.exe"',
    'if not exist "%APP_EXE%" (',
    '  echo Monocode Native executable not found at: %APP_EXE% 1>&2',
    '  exit /b 1',
    ')',
    'set "FIRST=%~1"',
    'if "%FIRST%"=="" (',
    '  start "" "%APP_EXE%"',
    '  exit /b 0',
    ')',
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
    '',
    'for %%A in (%*) do (',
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
    ')',
    '',
    'if "%~2"=="" if not "%FIRST:~0,1%"=="-" (',
    '  set "RAW_TARGET=%~1"',
    '  goto launch_cwd',
    ')',
    'if /i "%~1"=="--cwd" if not "%~2"=="" if "%~3"=="" (',
    '  set "RAW_TARGET=%~2"',
    '  goto launch_cwd',
    ')',
    '',
    'start "" "%APP_EXE%" %*',
    'exit /b 0',
    '',
    ':launch_cwd',
    'for %%I in ("%RAW_TARGET%") do set "TARGET_PATH=%%~fI"',
    'start "" "%APP_EXE%" --cwd "%TARGET_PATH%"',
    'exit /b 0',
    '',
    ':run_sync',
    '"%APP_EXE%" %*',
    'exit /b %ERRORLEVEL%',
    ''
  ) -join "`r`n"

  $monocodeSh = @'
#!/usr/bin/env sh
set -eu

script_dir="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
app_exe="$script_dir/../monocode-gpui.exe"

if [ ! -f "$app_exe" ]; then
  echo "Monocode Native executable not found at: $app_exe" >&2
  exit 1
fi

case "${1:-}" in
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

if [ "$#" -eq 1 ] && [ "${1#-}" = "$1" ]; then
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
'@ -replace "`r`n", "`n"

  $managePathPs1 = @'
param(
  [Parameter(Mandatory = $true)][ValidateSet("Add", "Remove")][string]$Action,
  [Parameter(Mandatory = $true)][string]$Entry
)
$ErrorActionPreference = "Stop"

function Normalize-PathEntry([string]$Value) {
  return $Value.Trim().Trim('"').TrimEnd('\', '/')
}

$target = Normalize-PathEntry $Entry
if ([string]::IsNullOrWhiteSpace($target)) { exit 0 }

$regKey = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey("Environment", $true)
if ($null -eq $regKey) {
  $regKey = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey("Environment")
}

try {
  $currentRaw = $regKey.GetValue("Path", "", [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
  if ($null -eq $currentRaw) { $currentRaw = "" }
  $parts = @()
  foreach ($segment in ($currentRaw -split ";")) {
    $trimmed = $segment.Trim()
    if (-not [string]::IsNullOrWhiteSpace($trimmed)) {
      $parts += $trimmed
    }
  }

  $filtered = @()
  foreach ($part in $parts) {
    if ((Normalize-PathEntry $part).ToLowerInvariant() -ne $target.ToLowerInvariant()) {
      $filtered += $part
    }
  }

  if ($Action -eq "Add") {
    $updated = @($filtered + $target)
  } else {
    $updated = $filtered
  }

  $newRaw = ($updated -join ";")
  if ($newRaw -ne $currentRaw) {
    $valueKind = [Microsoft.Win32.RegistryValueKind]::ExpandString
    $regKey.SetValue("Path", $newRaw, $valueKind)
    try {
      $sig = '[DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Auto)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);'
      $win32 = Add-Type -MemberDefinition $sig -Name "MonocodeEnvBroadcast" -Namespace "MonocodeNative" -PassThru -ErrorAction SilentlyContinue
      if ($null -ne $win32) {
        $result = [UIntPtr]::Zero
        [void]$win32::SendMessageTimeout([IntPtr]0xffff, 0x001A, [UIntPtr]::Zero, "Environment", 0x0002, 5000, [ref]$result)
      }
    } catch {}
  }
} finally {
  $regKey.Dispose()
}
'@

  Write-Utf8NoBom (Join-Path $binDir "monocode.cmd") $monocodeCmd
  Write-Utf8NoBom (Join-Path $binDir "monocode") $monocodeSh
  $managePathFile = Join-Path $binDir "manage-path.ps1"
  Write-Utf8NoBom $managePathFile $managePathPs1

  # Record InstallDir in HKCU so future NSIS installers target the same folder.
  try {
    $installReg = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey("Software\Monocode Native")
    if ($null -ne $installReg) {
      try {
        $installReg.SetValue("InstallDir", $Dest)
      } finally {
        $installReg.Dispose()
      }
    }
  } catch {}

  if (-not $NoPath) {
    & $managePathFile -Action Add -Entry $binDir
    Write-Output "CLI: $binDir\monocode.cmd (added $binDir to User PATH)"
  }

  if (-not $NoShortcuts) {
    try {
      $startMenuPrograms = [Environment]::GetFolderPath("Programs")
      if ($startMenuPrograms) {
        $shortcutPath = Join-Path $startMenuPrograms "Monocode Native.lnk"
        $shell = New-Object -ComObject WScript.Shell
        $shortcut = $shell.CreateShortcut($shortcutPath)
        $shortcut.TargetPath = $targetExe
        $shortcut.WorkingDirectory = $Dest
        $shortcut.IconLocation = "$targetExe,0"
        $shortcut.Save()
      }
    } catch {
      Write-Warning "Could not create Start Menu shortcut: $_"
    }
  }

  Write-Output "MONOCODE_INSTALL_STAGE=installing"

  if ($DeferSwapPid -gt 0) {
    $swapScriptPath = Join-Path ([System.IO.Path]::GetTempPath()) ("monocode-swap-" + [Guid]::NewGuid().ToString("N") + ".ps1")
    $swapScript = @'
param(
  [int]$WaitPid,
  [string]$DestDir,
  [switch]$ShouldRelaunch
)
$ErrorActionPreference = "Stop"

$targetExe = Join-Path $DestDir "monocode-gpui.exe"
$nextExe = Join-Path $DestDir "monocode-gpui.next.exe"
$previousExe = Join-Path $DestDir "monocode-gpui.previous.exe"

try {
  if ($WaitPid -gt 0) {
    $deadline = (Get-Date).AddSeconds(120)
    while ((Get-Date) -lt $deadline) {
      $proc = Get-Process -Id $WaitPid -ErrorAction SilentlyContinue
      if ($null -eq $proc) { break }
      Start-Sleep -Milliseconds 150
    }
  }

  $swapped = $false
  $hadPrevious = $false
  for ($attempt = 1; $attempt -le 20; $attempt++) {
    try {
      if (Test-Path -LiteralPath $previousExe) {
        Remove-Item -LiteralPath $previousExe -Force -ErrorAction SilentlyContinue
      }
      $hadPrevious = $false
      if (Test-Path -LiteralPath $targetExe) {
        Move-Item -LiteralPath $targetExe -Destination $previousExe -Force
        $hadPrevious = $true
      }
      Move-Item -LiteralPath $nextExe -Destination $targetExe -Force
      $swapped = $true
      break
    } catch {
      if ($hadPrevious -and (Test-Path -LiteralPath $previousExe) -and (-not (Test-Path -LiteralPath $targetExe))) {
        Move-Item -LiteralPath $previousExe -Destination $targetExe -Force -ErrorAction SilentlyContinue
      }
      Start-Sleep -Milliseconds 200
    }
  }

  if ($swapped) {
    Remove-Item -LiteralPath $previousExe -Force -ErrorAction SilentlyContinue
  } else {
    Remove-Item -LiteralPath $nextExe -Force -ErrorAction SilentlyContinue
  }

  if ($ShouldRelaunch.IsPresent -and (Test-Path -LiteralPath $targetExe)) {
    Start-Process -FilePath $targetExe -WorkingDirectory $DestDir
  }
} finally {
  Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue
}
'@
    Write-Utf8NoBom $swapScriptPath $swapScript
    $psHost = Get-PowerShellHost
    $encodedArgs = @(
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy", "Bypass",
      "-File", "`"$swapScriptPath`"",
      "-WaitPid", "$DeferSwapPid",
      "-DestDir", "`"$Dest`""
    )
    if ($doRelaunch) {
      $encodedArgs += "-ShouldRelaunch"
    }
    Start-Process -FilePath $psHost -ArgumentList $encodedArgs -WindowStyle Hidden | Out-Null
    Write-Output "MONOCODE_INSTALL_STAGE=done"
    Write-Output "Staged deferred swap: $targetExe (v$($env:MONOCODE_NATIVE_VERSION) $(if ($gitShortSha) { $gitShortSha } else { 'unknown' }))"
    exit 0
  }

  # Direct terminal install: close any running instance from $Dest before swapping.
  $normalizedTarget = $targetExe.ToLowerInvariant()
  $running = @(Get-Process -Name "monocode-gpui" -ErrorAction SilentlyContinue | Where-Object {
    try {
      $_.MainModule.FileName.ToLowerInvariant() -eq $normalizedTarget
    } catch {
      $false
    }
  })
  if ($running.Count -gt 0) {
    foreach ($proc in $running) {
      try { [void]$proc.CloseMainWindow() } catch {}
    }
    $deadline = (Get-Date).AddSeconds(6)
    while ((Get-Date) -lt $deadline) {
      $stillAlive = @($running | Where-Object { -not $_.HasExited })
      if ($stillAlive.Count -eq 0) { break }
      Start-Sleep -Milliseconds 200
    }
    foreach ($proc in $running) {
      if (-not $proc.HasExited) {
        Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
      }
    }
    Start-Sleep -Milliseconds 200
  }

  $hadPrevious = $false
  try {
    if (Test-Path -LiteralPath $previousExe) {
      Remove-Item -LiteralPath $previousExe -Force -ErrorAction SilentlyContinue
    }
    if (Test-Path -LiteralPath $targetExe) {
      Move-Item -LiteralPath $targetExe -Destination $previousExe -Force
      $hadPrevious = $true
    }
    Move-Item -LiteralPath $nextExe -Destination $targetExe -Force
    Remove-Item -LiteralPath $previousExe -Force -ErrorAction SilentlyContinue
  } catch {
    if ($hadPrevious -and (Test-Path -LiteralPath $previousExe) -and (-not (Test-Path -LiteralPath $targetExe))) {
      Move-Item -LiteralPath $previousExe -Destination $targetExe -Force -ErrorAction SilentlyContinue
    }
    Remove-Item -LiteralPath $nextExe -Force -ErrorAction SilentlyContinue
    throw "Failed to replace $targetExe (previous installation restored): $_"
  }

  Write-Output "MONOCODE_INSTALL_STAGE=done"
  Write-Output "Installed: $targetExe (v$($env:MONOCODE_NATIVE_VERSION) $(if ($gitShortSha) { $gitShortSha } else { 'unknown' }))"

  if ($doRelaunch) {
    Start-Process -FilePath $targetExe -WorkingDirectory $Dest
  }
} finally {
  if ($worktreeDir) {
    & git -C $repoRoot worktree remove --force $worktreeDir 2>$null | Out-Null
    if (Test-Path -LiteralPath $worktreeDir) {
      Remove-Item -LiteralPath $worktreeDir -Recurse -Force -ErrorAction SilentlyContinue
    }
    & git -C $repoRoot worktree prune 2>$null | Out-Null
  }
  if ($worktreeParent -and (Test-Path -LiteralPath $worktreeParent)) {
    Remove-Item -LiteralPath $worktreeParent -Recurse -Force -ErrorAction SilentlyContinue
  }
}
