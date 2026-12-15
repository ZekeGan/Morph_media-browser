; R-630: added to Tauri's installer.

!macro MORPH_TEXT OUT EN TW CN JA ES
  StrCpy ${OUT} "${EN}"
  ${If} $LANGUAGE == 1028
    StrCpy ${OUT} "${TW}"
  ${ElseIf} $LANGUAGE == 2052
    StrCpy ${OUT} "${CN}"
  ${ElseIf} $LANGUAGE == 1041
    StrCpy ${OUT} "${JA}"
  ${ElseIf} $LANGUAGE == 3082
  ${OrIf} $LANGUAGE == 1034
    StrCpy ${OUT} "${ES}"
  ${EndIf}
!macroend

; After M:orph is closed its Node process may still be finishing a write. It is waited for, never ended: until then
; its files cannot be replaced or deleted.
!macro MORPH_WAIT_CLOSED
  !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
  ${If} ${FileExists} "$INSTDIR\node.exe"
    ${For} $R7 1 140
      ClearErrors
      FileOpen $R6 "$INSTDIR\node.exe" a
      ${IfNot} ${Errors}
        FileClose $R6
        ${Break}
      ${EndIf}
      Sleep 500
    ${Next}
    ClearErrors
  ${EndIf}
!macroend

; The Electron version (up to 0.44) is another program to Windows; left installed, there would be two M:orph that
; cannot run at the same time. Offer to remove it. Both keep their data in %APPDATA%\morph, which neither uninstaller
; deletes. A silent installation leaves it alone.
!define OLD_VERSION "Software\Microsoft\Windows\CurrentVersion\Uninstall\ee553f0b-ea09-5a56-8d9f-bcdc2d2af054"

!macro MORPH_REMOVE_OLD
  ReadRegStr $R8 HKCU "${OLD_VERSION}" "QuietUninstallString"
  ${If} $R8 != ""
    !insertmacro MORPH_TEXT $R9 \
      "An earlier version of M:orph is installed. Remove it? Your settings and records are kept." \
      "已安裝較舊的 M:orph。要移除它嗎？設定與記錄都會保留。" \
      "已安装较旧的 M:orph。要移除它吗？设置与记录都会保留。" \
      "以前のバージョンの M:orph がインストールされています。削除しますか？設定と記録は残ります。" \
      "Hay instalada una versión anterior de M:orph. ¿Quitarla? Se conservan los ajustes y los registros."
    ${If} ${Cmd} `MessageBox MB_YESNO|MB_ICONQUESTION "$R9" /SD IDNO IDYES`
      ; The old uninstaller would end a running M:orph without asking. A running one holds this file.
      !insertmacro MORPH_TEXT $R9 \
        "M:orph is open. Close it, then choose Retry." \
        "M:orph 還開著。請先關閉它，再按「重試」。" \
        "M:orph 还开着。请先关闭它，再按“重试”。" \
        "M:orph が開いています。閉じてから「再試行」を押してください。" \
        "M:orph está abierto. Ciérrelo y pulse Reintentar."
      ${Do}
        ${IfNot} ${FileExists} "$APPDATA\morph\lockfile"
          ${Break}
        ${EndIf}
        ClearErrors
        FileOpen $R6 "$APPDATA\morph\lockfile" a
        ${IfNot} ${Errors}
          FileClose $R6
          ${Break}
        ${EndIf}
        ${If} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$R9" /SD IDCANCEL IDCANCEL`
          Abort
        ${EndIf}
      ${Loop}
      ; The uninstaller goes on in a copy of itself, so waiting for the process is not enough: its registry key goes
      ; last. The new files must not be there before, as both may use the same folder.
      SetOutPath "$TEMP"
      ExecWait '$R8'
      ${For} $R7 1 120
        ReadRegStr $R8 HKCU "${OLD_VERSION}" "QuietUninstallString"
        ${If} $R8 == ""
          ${Break}
        ${EndIf}
        Sleep 500
      ${Next}
      ${If} $R8 != ""
        !insertmacro MORPH_TEXT $R9 \
          "The earlier version could not be removed. Remove it in Windows Settings, then install again." \
          "無法移除較舊的版本。請到 Windows 設定移除它，再重新安裝。" \
          "无法移除较旧的版本。请到 Windows 设置移除它，再重新安装。" \
          "以前のバージョンを削除できませんでした。Windows の設定で削除してから、もう一度インストールしてください。" \
          "No se pudo quitar la versión anterior. Quítela en Configuración de Windows y vuelva a instalar."
        MessageBox MB_OK|MB_ICONSTOP "$R9" /SD IDOK
        Abort
      ${EndIf}
      Sleep 1000
      SetOutPath "$INSTDIR"
      ClearErrors
    ${EndIf}
  ${EndIf}

  ; Installed for all users: removing it needs an administrator, so only say so.
  SetRegView 64
  ReadRegStr $R8 HKLM "${OLD_VERSION}" "QuietUninstallString"
  SetRegView lastused
  ${If} $R8 != ""
    !insertmacro MORPH_TEXT $R9 \
      "An earlier version of M:orph is installed for all users. Remove it in Windows Settings; your settings and records are kept." \
      "這台電腦為所有使用者安裝了較舊的 M:orph。請到 Windows 設定移除它，設定與記錄都會保留。" \
      "这台电脑为所有用户安装了较旧的 M:orph。请到 Windows 设置移除它，设置与记录都会保留。" \
      "以前のバージョンの M:orph がすべてのユーザー向けにインストールされています。Windows の設定で削除してください。設定と記録は残ります。" \
      "Hay una versión anterior de M:orph instalada para todos los usuarios. Quítela en Configuración de Windows; se conservan los ajustes y los registros."
    MessageBox MB_OK|MB_ICONINFORMATION "$R9" /SD IDOK
  ${EndIf}
  ClearErrors
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro MORPH_REMOVE_OLD
  !insertmacro MORPH_WAIT_CLOSED
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro MORPH_WAIT_CLOSED
!macroend
