; The app is called Workbench, but the installer's product name stays
; TimeLogger: it decides the install folder and the Windows registration, so
; changing it would install a second copy beside the first instead of updating
; it. These hooks rename only what people see.

!ifndef SHOWNNAME
  !define SHOWNNAME "Workbench"
!endif

; Renames our shortcut in a folder, which keeps its settings and any pins.
; A shortcut of that name pointing somewhere else is left alone.
!macro RenameOurShortcut FOLDER
  !insertmacro IsShortcutTarget "${FOLDER}\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
  Pop $0
  ${If} $0 = 1
    ; A reinstall makes the old name again beside the renamed one.
    Delete "${FOLDER}\${SHOWNNAME}.lnk"
    Rename "${FOLDER}\${PRODUCTNAME}.lnk" "${FOLDER}\${SHOWNNAME}.lnk"
  ${EndIf}
!macroend

!macro RemoveOurRenamedShortcut FOLDER
  !insertmacro IsShortcutTarget "${FOLDER}\${SHOWNNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
  Pop $0
  ${If} $0 = 1
    !insertmacro UnpinShortcut "${FOLDER}\${SHOWNNAME}.lnk"
    Delete "${FOLDER}\${SHOWNNAME}.lnk"
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  !insertmacro RenameOurShortcut "$SMPROGRAMS"
  !insertmacro RenameOurShortcut "$DESKTOP"
  ; The name in Windows' list of installed apps.
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayName" "${SHOWNNAME}"
!macroend

; The installer's own clean-up only looks for the old name. An update keeps shortcuts.
!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    !insertmacro RemoveOurRenamedShortcut "$SMPROGRAMS"
    !insertmacro RemoveOurRenamedShortcut "$DESKTOP"
  ${EndIf}
!macroend
