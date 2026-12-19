; PulseCode CLI PATH integration for the Tauri NSIS installer.
;
; The CLI is installed at "$INSTDIR\bin\pulsecode-cli.exe". The bundled
; nsis-cli-path.ps1 helper edits the per-user PATH without NSIS's 1024-char
; variable limit, preserving existing entries and REG_EXPAND_SZ variables.
; Updates keep the entry; uninstall removes only the exact install directory.

!ifndef PULSECODECLI_PATH_NSH
!define PULSECODECLI_PATH_NSH

!include "LogicLib.nsh"

!define PULSECODECLI_POWERSHELL '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File'

!macro NSIS_HOOK_POSTINSTALL
  nsExec::ExecToStack '${PULSECODECLI_POWERSHELL} "$INSTDIR\bin\nsis-cli-path.ps1" add "$INSTDIR\bin"'
  Pop $0
  Pop $1
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Copy the helper before Tauri removes resources so POSTUNINSTALL can run it
  ; only after the uninstall has actually completed.
  ${If} $UpdateMode <> 1
    ClearErrors
    CopyFiles /SILENT /FILESONLY "$INSTDIR\bin\nsis-cli-path.ps1" "$TEMP\PulseCodeCliPathUninstall.ps1"
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    nsExec::ExecToStack '${PULSECODECLI_POWERSHELL} "$TEMP\PulseCodeCliPathUninstall.ps1" remove "$INSTDIR\bin"'
    Pop $0
    Pop $1
    Delete "$TEMP\PulseCodeCliPathUninstall.ps1"
  ${EndIf}
!macroend

!endif
