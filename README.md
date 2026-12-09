# Torrentscope

Torrent-Client für Windows (Electron + React + WebTorrent) mit Live-Graphen und einem Mitschnitt **jedes einzelnen Lese- und Schreibvorgangs auf der Platte**.

## Starten

```powershell
npm install
node node_modules/electron/install.js   # nur nötig, wenn npm Installationsskripte blockiert
npm run dev                             # Entwicklungsmodus
npm run build; npm start                # Produktions-Build starten
npm test                                # Unit-Tests
npm run typecheck
```

Für ein separates Datenverzeichnis (z. B. zum Testen): `$env:TORRENTSCOPE_USERDATA = "C:\pfad"; npm run dev`.

## Installer bauen

```powershell
npm run dist        # → release\Torrentscope-Setup-<version>.exe (NSIS, x64)
npm run dist:dir    # nur entpackt → release\win-unpacked\Torrentscope.exe
```

- Konfiguration: `electron-builder.yml`, Icon wird von `scripts/make-icon.mjs` erzeugt (`build/icon.ico`).
- Der Installer fragt nach dem Zielordner, legt Desktop- und Startmenü-Verknüpfung an und registriert Torrentscope für `.torrent`-Dateien. `build/installer.nsh` merkt sich dabei den vorherigen Handler (z. B. uTorrent) und stellt ihn beim Deinstallieren wieder her. Für `magnet:`-Links gibt es in den Einstellungen einen eigenen Button.
- Die Benutzerdaten unter `%APPDATA%\Torrentscope` bleiben beim Deinstallieren erhalten.
- **Lange Pfade:** NSIS kann keine Pfade über 260 Zeichen öffnen. Liegt das Projekt sehr tief, vorher per `subst T: <Projektordner>` auf ein Laufwerk legen und von `T:\` aus bauen.
- Der Installer ist nicht signiert, deshalb zeigt Windows SmartScreen beim ersten Start eine Warnung („Weitere Informationen“ → „Trotzdem ausführen“).

## Wie der Disk-Mitschnitt funktioniert

`src/main/engine/InstrumentedStore.ts` ersetzt den Chunk-Store von WebTorrent und protokolliert jeden `put` (Schreiben) und `get` (Lesen) mit Piece, Offset, Länge, betroffenen Dateien inklusive Datei-Offset, Dauer und Grund:

| Grund | Woran er erkannt wird |
|---|---|
| Download | jeder verifizierte Piece-Schreibvorgang |
| Upload | eingehender `request` eines Peers (über `wireTap.ts`), inklusive Peer-Adresse |
| Hash-Prüfung | `torrent._verifyPiece` ist gerade aktiv (Fortsetzen/Neuprüfung) |
| Stream/Vorschau | alle übrigen Lesezugriffe (Vorschau-Server, Dateistreams) |

Der RAM-Cache ist standardmäßig aus (`storeCacheSlots = 0`), damit wirklich jeder Lesevorgang auf der Platte landet und geloggt wird.

Alle Logs laufen durch `LogBus`: ein Ringpuffer mit höchstens 5.000 Einträgen (Einstellung 500–5.000; die Logdatei enthält alles), gebündelte Weitergabe an die UI alle 250 ms und eine NDJSON-Datei mit Rotation unter `%APPDATA%\Torrentscope\logs`. Die Datei wird ebenfalls gebündelt geschrieben (ein `write` pro 250 ms).

## Leistung und Datensicherheit

Korrekturen an WebTorrents Verhalten (alle in `TorrentEngine.ts`, ohne die Bibliothek zu verändern):

- **Piece-Auswahl (`fastPieceSelection`):** WebTorrents „Rarest First“ durchsucht für jeden empfangenen Block alle Pieces, auch vorhandene, und das wiederholt (O(n²)). Ersetzt durch eine Suche nur über fehlende Pieces mit derselben Auswahl-Logik. Lokal gemessen: Main-CPU pro 129-MB-Download von 9 s auf 3,3 s, Durchsatz von 13 auf 31 MB/s.
- **Piece-Auswahl ohne Wiederholungssuche (`pieceSelect.ts`):** Lehnt WebTorrent ein gewähltes Piece ab, suchte es erneut über alle fehlenden Pieces. Jetzt ein Durchlauf pro Auswahl, gleiche Reihenfolge (seltenstes zuerst, bei Gleichstand zufällig). Lokal gemessen (4-GB-Torrent): längster Hänger des Main-Prozesses von 1,1 s auf unter 0,3 s.
- **MSE-Schlüsseltausch (`fastMse.ts`):** `crypto.createDiffieHellman` prüft bei jeder verschlüsselten Verbindung die Primzahl, in Electron ~45 ms synchron. Ersetzt durch dieselbe Rechnung mit BigInt (< 1 ms).
- **Gebündeltes Schreiben (`coalesceWrites.ts`):** Protokollnachrichten an einen Peer gehen pro Durchlauf mit einem `writev` raus statt einzeln.
- **Portwahl (`portPicker.ts`):** Ohne fest eingestellten Port wird ein Port gewählt, der für TCP und UDP frei ist. Unter Windows sind oft UDP-Bereiche reserviert; vorher scheiterte uTP dort, und der Client startete in einer Schleife neu (Downloads standen still).
- **uTP-Rückfall (`fastUtpFallback`):** Kommt eine uTP-Verbindung nicht zustande, wird sofort per TCP verbunden. Ohne diese Korrektur wartet WebTorrent drei Wiederholungen ab (gemessen ~45 s pro Peer ohne uTP).
- **Datei-Fortschritt (`fileDownloaded` in `bits.ts`):** WebTorrents `file.downloaded` zieht bei Dateien, die genau auf einer Piece-Grenze enden, das ganze letzte Piece ab. Fertige Torrents standen dadurch dauerhaft bei 99,9 %, und eine spätere Änderung der Dateiauswahl hob den Abschluss wieder auf.
- **Gesicherter Fortschritt (`syncProgress`):** Alle 15 s wird das Bitfield kopiert, danach werden die seither beschriebenen Dateien per `fsync` geschrieben. Erst dann gilt die Kopie als gesichert (`syncedBitfield`). Nach Absturz oder Stromausfall setzt der Torrent dort fort, statt alles neu zu prüfen.

Einstellungen dazu: Verbindungen pro Torrent (Standard 100), zusätzliche öffentliche Tracker (nur für nicht-private Torrents) und „Nach Abschluss alle Daten noch einmal prüfen“.

Die Oberfläche filtert Logs inkrementell (`lib/logFilter.ts`), verdichtet Graphen auf höchstens 400 Punkte (`lib/downsample.ts`), rendert nur sichtbare Zeilen der Torrent-Liste und fragt in der Detailansicht nur die Daten des offenen Tabs ab.

Tastenkürzel: **F1** oder **?** in der App.

## Aufbau

```
src/main/index.ts                  Einstieg (lädt app.ts)
src/main/app.ts                    Fenster, Tray, IPC, Benachrichtigungen, Zwischenablage
src/main/engine/TorrentEngine.ts   WebTorrent-Steuerung, Warteschlange, Seed-Ziele, Zeitplan, Statistik
src/main/engine/InstrumentedStore.ts
src/main/engine/wireTap.ts         BitTorrent-Protokoll pro Peer (ein- und ausgehend)
src/main/engine/previewServer.ts   HTTP-Streaming mit Range-Requests (nur 127.0.0.1, Token)
src/main/log/LogBus.ts
src/renderer/src/                  React-UI (Zustand, Recharts, Tailwind)
```

**Bündelung und Start:** WebTorrent, parse-torrent, create-torrent, mime und fs-chunk-store werden in den Main-Prozess gebündelt (deshalb `devDependencies`). In `dependencies` stehen nur Module, die zur Laufzeit aus `node_modules` geladen werden: die nativen `utp-native` und `fs-native-extensions` sowie `geoip-lite` (Datendateien). Das Fenster öffnet sofort, die Engine wird erst danach geladen; IPC-Aufrufe warten so lange.

**WebRTC:** WebTorrent lädt über `simple-peer` das native Modul `node-datachannel`. Ein Desktop-Client braucht WebRTC nicht, deshalb ersetzt `electron.vite.config.ts` das Polyfill beim Bündeln durch `src/main/webrtc-stub.ts`, und `node-datachannel` wird nicht mitgepackt. Es werden nur WebSocket-Tracker übersprungen, die ausschließlich Browser-Peers liefern.

## Lizenz

MIT – siehe [LICENSE](LICENSE).
