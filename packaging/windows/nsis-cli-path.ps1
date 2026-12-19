param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('add', 'remove')]
  [string]$Mode,

  [Parameter(Mandatory = $true)]
  [string]$Directory,

  [string]$RegistrySubKey = 'Environment',
  [string]$ValueName = 'Path'
)

$ErrorActionPreference = 'Stop'

try {
  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($RegistrySubKey, $true)
  if (-not $key) {
    throw "Registry key not found: HKCU\$RegistrySubKey"
  }

  $valueNames = $key.GetValueNames()
  $hasValue = $valueNames -contains $ValueName
  $raw = [string]$key.GetValue($ValueName, '', 'DoNotExpandEnvironmentNames')
  if ($hasValue) {
    $kind = $key.GetValueKind($ValueName)
  } else {
    $kind = [Microsoft.Win32.RegistryValueKind]::ExpandString
  }

  $target = $Directory.Trim().Trim('"').TrimEnd('\')
  if ($target.Length -eq 0) {
    throw 'Target directory is empty'
  }
  $normalizedTarget = $target.ToLowerInvariant()
  $tokens = if ($raw.Length -eq 0) { @() } else { @($raw -split ';') }
  $changed = $false
  $result = $raw

  if ($Mode -eq 'add') {
    $exists = $false
    foreach ($token in $tokens) {
      $normalized = $token.Trim().Trim('"').TrimEnd('\').ToLowerInvariant()
      if ($normalized -eq $normalizedTarget) {
        $exists = $true
        break
      }
    }

    if (-not $exists) {
      if ($raw.Length -eq 0) {
        $result = $target
      } elseif ($raw.EndsWith(';')) {
        $result = $raw + $target
      } else {
        $result = $raw + ';' + $target
      }
      $changed = $true
    }
  } else {
    $kept = New-Object System.Collections.Generic.List[string]
    foreach ($token in $tokens) {
      if ($token.Length -eq 0) {
        continue
      }
      $normalized = $token.Trim().Trim('"').TrimEnd('\').ToLowerInvariant()
      if ($normalized -eq $normalizedTarget) {
        $changed = $true
        continue
      }
      $kept.Add($token)
    }
    if ($changed) {
      $result = $kept -join ';'
    }
  }

  if ($changed -or -not $hasValue) {
    $key.SetValue($ValueName, $result, $kind)
  }
  $key.Close()

  if ($changed) {
    Add-Type -Namespace PulseCode -Name Native -MemberDefinition @'
[DllImport("user32.dll", CharSet = CharSet.Unicode)]
public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);
'@
    $broadcastResult = [UIntPtr]::Zero
    [void][PulseCode.Native]::SendMessageTimeout(
      [IntPtr]0xffff,
      0x1a,
      [UIntPtr]::Zero,
      'Environment',
      2,
      5000,
      [ref]$broadcastResult
    )
  }

  exit 0
} catch {
  exit 1
}
