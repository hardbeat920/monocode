Unicode True
!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "LogicLib.nsh"
!define NATIVE_DISPLAY_NAME "PulseCode Native"
Name "${NATIVE_DISPLAY_NAME}"
OutFile "@OUTFILE@"
InstallDir "$LOCALAPPDATA\Programs\Monocode Native"
InstallDirRegKey HKCU "Software\Monocode Native" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma
VIProductVersion "@WINDOWS_VERSION@"
VIAddVersionKey "ProductName" "${NATIVE_DISPLAY_NAME}"
VIAddVersionKey "FileDescription" "${NATIVE_DISPLAY_NAME} preview installer"
VIAddVersionKey "FileVersion" "@VERSION@"
!define MUI_ICON "@ICON@"
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
Var UpdatePID
Var HadPrevious
Var HadLegacyPrevious

; Only clean up links to this installation, not unrelated links with the same name.
; Input: $0 (path); output: $5 (1 if it matches); scratch: $1-$4.
!macro NativeShortcutMatches PREFIX
Function ${PREFIX}NativeShortcutMatches
  StrCpy $5 0
  IfFileExists "$0" 0 done
  System::Call 'ole32::CoInitialize(p 0) i .r1'
  IntCmp $1 0 initialized done initialized
  initialized:
  ; CLSID_ShellLink, IID_IShellLinkW and IID_IPersistFile.
  System::Call 'ole32::CoCreateInstance(g "{00021401-0000-0000-C000-000000000046}", p 0, i 1, g "{000214F9-0000-0000-C000-000000000046}", *p .r2) i .r1'
  StrCmp $1 0 0 uninitialize
  System::Call '$2->0(g "{0000010B-0000-0000-C000-000000000046}", *p .r3) i .r1'
  StrCmp $1 0 0 release_link
  System::Call '$3->5(w r0, i 0) i .r1'
  System::Call '$3->2()'
  StrCmp $1 0 0 release_link
  System::Call '$2->3(w .r4, i ${NSIS_MAX_STRLEN}, p 0, i 0) i .r1'
  StrCmp $1 0 0 release_link
  ; One release only: links created before the rename target the legacy copy.
  StrCmp $4 "$INSTDIR\pulsecode-gpui.exe" 0 legacy_target_ok
  StrCmp $4 "$INSTDIR\monocode-gpui.exe" 0 legacy_target_ok
  Goto release_link
  legacy_target_ok:
  System::Call '$2->10(w .r4, i ${NSIS_MAX_STRLEN}) i .r1'
  StrCmp $1 0 0 release_link
  StrCmp $4 "" 0 release_link
  StrCpy $5 1
  release_link:
  System::Call '$2->2()'
  uninitialize:
  System::Call 'ole32::CoUninitialize()'
  done:
FunctionEnd
!macroend
!insertmacro NativeShortcutMatches ""
!insertmacro NativeShortcutMatches "un."

!macro DeleteNativeShortcut PREFIX PATH
  StrCpy $0 "${PATH}"
  Call ${PREFIX}NativeShortcutMatches
  ${If} $5 == 1
    Delete "$0"
  ${EndIf}
!macroend

!macro InstallNativeShortcut DIRECTORY
  StrCpy $0 "${DIRECTORY}\${NATIVE_DISPLAY_NAME}.lnk"
  ${If} ${FileExists} "$0"
    Call NativeShortcutMatches
  ${Else}
    StrCpy $5 0
    ClearErrors
    CreateShortcut "$0" "$INSTDIR\pulsecode-gpui.exe"
    ${IfNot} ${Errors}
      StrCpy $5 1
    ${EndIf}
  ${EndIf}
  ${If} $5 == 1
    !insertmacro DeleteNativeShortcut "" "${DIRECTORY}\Monocode Native.lnk"
  ${EndIf}
!macroend

Function .onInit
  ${GetParameters} $R0
  ${GetOptions} $R0 "/UPDATEPID=" $UpdatePID
  StrCmp $UpdatePID "" ready
  System::Call 'kernel32::OpenProcess(i 0x00100000, i 0, i $UpdatePID) p .r1'
  StrCmp $1 0 ready
  System::Call 'kernel32::WaitForSingleObject(p r1, i 120000) i .r2'
  System::Call 'kernel32::CloseHandle(p r1)'
  StrCmp $2 0 ready
  Abort "${NATIVE_DISPLAY_NAME} did not close. Please try updating again."
  ready:
FunctionEnd
Section "${NATIVE_DISPLAY_NAME}"
  SetOutPath "$INSTDIR"
  ClearErrors
  File /oname=pulsecode-gpui.next.exe "@STAGE@\pulsecode-gpui.exe"
  IfErrors install_failed
  StrCpy $HadPrevious 0
  IfFileExists "$INSTDIR\pulsecode-gpui.exe" 0 replace_binary
  Delete "$INSTDIR\pulsecode-gpui.previous.exe"
  ClearErrors
  Rename "$INSTDIR\pulsecode-gpui.exe" "$INSTDIR\pulsecode-gpui.previous.exe"
  IfErrors install_failed
  StrCpy $HadPrevious 1
  replace_binary:
  ClearErrors
  Rename "$INSTDIR\pulsecode-gpui.next.exe" "$INSTDIR\pulsecode-gpui.exe"
  IfErrors rollback_binary
  ; One release only: install the pre-rename executable name too. This copy is
  ; optional; its failure never rolls back the already-replaced primary binary.
  ClearErrors
  File /oname=monocode-gpui.next.exe "@STAGE@\monocode-gpui.exe"
  IfErrors install_legacy_failed
  StrCpy $HadLegacyPrevious 0
  IfFileExists "$INSTDIR\monocode-gpui.exe" 0 replace_legacy_binary
  Delete "$INSTDIR\monocode-gpui.previous.exe"
  ClearErrors
  Rename "$INSTDIR\monocode-gpui.exe" "$INSTDIR\monocode-gpui.previous.exe"
  IfErrors install_legacy_failed
  StrCpy $HadLegacyPrevious 1
  replace_legacy_binary:
  ClearErrors
  Rename "$INSTDIR\monocode-gpui.next.exe" "$INSTDIR\monocode-gpui.exe"
  IfErrors rollback_legacy_binary
  Delete "$INSTDIR\monocode-gpui.previous.exe"
  Goto legacy_done
  rollback_legacy_binary:
  StrCmp $HadLegacyPrevious 1 0 install_legacy_failed
  Rename "$INSTDIR\monocode-gpui.previous.exe" "$INSTDIR\monocode-gpui.exe"
  install_legacy_failed:
  Delete "$INSTDIR\monocode-gpui.next.exe"
  legacy_done:
  File "@STAGE@\native-install.json"
  File /r "@STAGE@\licenses"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "Software\Monocode Native" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MonocodeNative" "DisplayName" "${NATIVE_DISPLAY_NAME}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MonocodeNative" "DisplayVersion" "@VERSION@"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MonocodeNative" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  !insertmacro InstallNativeShortcut "$SMPROGRAMS"
  !insertmacro InstallNativeShortcut "$DESKTOP"
  Delete "$INSTDIR\pulsecode-gpui.previous.exe"
  Goto install_done
  rollback_binary:
  StrCmp $HadPrevious 1 0 install_failed
  Rename "$INSTDIR\pulsecode-gpui.previous.exe" "$INSTDIR\pulsecode-gpui.exe"
  install_failed:
  Delete "$INSTDIR\pulsecode-gpui.next.exe"
  MessageBox MB_ICONSTOP "${NATIVE_DISPLAY_NAME} could not be updated. The previous executable was retained. Close other ${NATIVE_DISPLAY_NAME} processes and try again."
  Abort
  install_done:
SectionEnd
Function .onInstFailed
  StrCmp $UpdatePID "" failed_done
  IfFileExists "$INSTDIR\pulsecode-gpui.exe" 0 failed_done
  Exec '"$INSTDIR\pulsecode-gpui.exe"'
  failed_done:
FunctionEnd
Function .onInstSuccess
  StrCmp $UpdatePID "" done
  Exec '"$INSTDIR\pulsecode-gpui.exe"'
  done:
FunctionEnd
Section "Uninstall"
  !insertmacro DeleteNativeShortcut "un." "$SMPROGRAMS\${NATIVE_DISPLAY_NAME}.lnk"
  !insertmacro DeleteNativeShortcut "un." "$DESKTOP\${NATIVE_DISPLAY_NAME}.lnk"
  !insertmacro DeleteNativeShortcut "un." "$SMPROGRAMS\Monocode Native.lnk"
  !insertmacro DeleteNativeShortcut "un." "$DESKTOP\Monocode Native.lnk"
  Delete "$INSTDIR\pulsecode-gpui.exe"
  Delete "$INSTDIR\monocode-gpui.exe"
  Delete "$INSTDIR\monocode-gpui.next.exe"
  Delete "$INSTDIR\monocode-gpui.previous.exe"
  Delete "$INSTDIR\native-install.json"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir /r "$INSTDIR\licenses"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "Software\Monocode Native"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MonocodeNative"
SectionEnd
