; Torrentscope – Ergänzungen zum electron-builder-Installer
;
; Problem: electron-builder setzt bei der Installation den Standard-Handler für .torrent
; auf Torrentscope, stellt beim Deinstallieren aber den vorherigen Handler
; (z. B. uTorrent oder qBittorrent) nicht wieder her.
; Lösung: Vor dem Registrieren den alten Wert merken, beim Deinstallieren zurückschreiben.

!define TS_PROGID "Torrentscope.torrent"
!define TS_SETUPKEY "Software\Torrentscope\Setup"

; Läuft im Install-Abschnitt nach dem Entfernen einer Altversion und VOR registerFileAssociations.
!macro customFiles_x64
  Push $0
  Push $1
  ReadRegStr $1 SHELL_CONTEXT "${TS_SETUPKEY}" "Saved"
  ${If} $1 != "1"
    ReadRegStr $0 SHELL_CONTEXT "Software\Classes\.torrent" ""
    ${If} $0 != "${TS_PROGID}"
      WriteRegStr SHELL_CONTEXT "${TS_SETUPKEY}" "PrevTorrentHandler" "$0"
      WriteRegStr SHELL_CONTEXT "${TS_SETUPKEY}" "Saved" "1"
    ${EndIf}
  ${EndIf}
  Pop $1
  Pop $0
!macroend

!macro customUnInstall
  ; Bei einem Update (alte Version wird vor der neuen entfernt) nichts zurücksetzen
  ${IfNot} ${isUpdated}
    Push $0
    Push $1
    ReadRegStr $1 SHELL_CONTEXT "${TS_SETUPKEY}" "Saved"
    ReadRegStr $0 SHELL_CONTEXT "Software\Classes\.torrent" ""
    ${If} $1 == "1"
    ${AndIf} $0 == "${TS_PROGID}"
      ReadRegStr $0 SHELL_CONTEXT "${TS_SETUPKEY}" "PrevTorrentHandler"
      ${If} $0 == ""
        DeleteRegValue SHELL_CONTEXT "Software\Classes\.torrent" ""
      ${Else}
        WriteRegStr SHELL_CONTEXT "Software\Classes\.torrent" "" "$0"
      ${EndIf}
    ${EndIf}
    DeleteRegKey SHELL_CONTEXT "${TS_SETUPKEY}"
    DeleteRegKey /ifempty SHELL_CONTEXT "Software\Torrentscope"
    Pop $1
    Pop $0
  ${EndIf}
!macroend
