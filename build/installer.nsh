; ============================================================
;  Yi-One NSIS Installer — Custom Finish Page
;  Adds two checkboxes on the final install step:
;    [x] 现在运行 Yi-One
;    [x] 创建桌面快捷方式
;  Desktop shortcut survives silent auto-updates.
; ============================================================

; ---- During silent install (auto-update): auto-create shortcut ----
; ---- Interactive install: let the checkbox handle it ----
!macro customInstall
  IfSilent +1 skipAutoShortcut
    CreateShortCut "$DESKTOP\${APP_FILENAME}.lnk" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
    ClearErrors
    WinShell::SetLnkAUMI "$DESKTOP\${APP_FILENAME}.lnk" "${APP_ID}"
    System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
  skipAutoShortcut:
!macroend

; ---- Checkbox 1: "Run Now" ----
; ---- Checkbox 2: "Create Desktop Shortcut" (SHOWREADME slot) ----
!macro customFinishPage

  Function StartApp
    ${if} ${isUpdated}
      StrCpy $1 "--updated"
    ${else}
      StrCpy $1 ""
    ${endif}
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
  FunctionEnd

  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
  !define MUI_FINISHPAGE_RUN_TEXT "现在运行 Yi-One"

  Function CreateDesktopShortcut
    CreateShortCut "$DESKTOP\${APP_FILENAME}.lnk" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
    ClearErrors
    WinShell::SetLnkAUMI "$DESKTOP\${APP_FILENAME}.lnk" "${APP_ID}"
    System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
  FunctionEnd

  !define MUI_FINISHPAGE_SHOWREADME
  !define MUI_FINISHPAGE_SHOWREADME_TEXT "创建桌面快捷方式"
  !define MUI_FINISHPAGE_SHOWREADME_FUNCTION "CreateDesktopShortcut"
  !define MUI_FINISHPAGE_SHOWREADME_CHECKED

  !insertmacro MUI_PAGE_FINISH

!macroend

; ---- Uninstaller: only delete shortcut during interactive uninstall ----
; ---- Silent uninstall (auto-update) keeps the shortcut alive ----
!macro customUnInstall
  IfSilent +1 deleteShortcut
    ; Silent uninstall (part of auto-update) — keep the shortcut
    Goto doneUninstall
  deleteShortcut:
    ${if} ${FileExists} "$DESKTOP\${APP_FILENAME}.lnk"
      WinShell::UninstShortcut "$DESKTOP\${APP_FILENAME}.lnk"
      Delete "$DESKTOP\${APP_FILENAME}.lnk"
    ${endIf}
  doneUninstall:
!macroend
