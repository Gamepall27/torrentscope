import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, Notification, screen, shell, Tray } from 'electron'
import { appendFileSync, mkdirSync, readFileSync, statfsSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { InvokeApi } from '../shared/api'
import { clampLogBuffer, type LogEntry, type LogQuery, type MainEventName, type MainEvents, type Settings, type TorrentSource } from '../shared/types'
import type { TorrentEngine } from './engine/TorrentEngine'
import { PreviewServer } from './engine/previewServer'
import { fmtBytes } from './engine/format'
import { makeIconPng } from './icon'
import { LogBus } from './log/LogBus'
import { Persistence, defaultSettings } from './persistence'
import { RateLimiter, errMessage } from './resilience'

const here = fileURLToPath(new URL('.', import.meta.url))

// Eigenes Datenverzeichnis (z. B. für Tests): TORRENTSCOPE_USERDATA=...
if (process.env.TORRENTSCOPE_USERDATA) app.setPath('userData', resolve(process.env.TORRENTSCOPE_USERDATA))
app.setName('Torrentscope')
// Muss zur appId des Installers passen, sonst zeigt Windows keine Benachrichtigungen aus der installierten App
if (process.platform === 'win32' && app.isPackaged) app.setAppUserModelId('de.torrentscope.app')

if (!app.requestSingleInstanceLock()) {
  app.quit()
  process.exit(0)
}

let win: BrowserWindow | null = null
let tray: Tray | null = null
let quitting = false
let rendererReady = false
const pendingExternal: TorrentSource[] = []

const persist = new Persistence(app.getPath('userData'))
let settings: Settings = persist.loadSettings(defaultSettings(app.getPath('downloads')))
/** true, wenn die letzte Sitzung nicht sauber beendet wurde (Absturz, Stromausfall, Task-Manager) */
const uncleanExit = persist.markRunning()

// ---------------------------------------------------------------------------
// Globaler Fehlerschutz: Kein Fehler darf den Main-Prozess (und damit alle Downloads) beenden
// ---------------------------------------------------------------------------

const crashToasts = new RateLimiter(1, 60_000)
let busRef: LogBus | null = null

function writeCrashLog(kind: string, err: unknown): void {
  try {
    mkdirSync(persist.logsDir, { recursive: true })
    const stack = (err as Error)?.stack ?? errMessage(err)
    appendFileSync(join(persist.logsDir, 'crash.log'), `[${new Date().toISOString()}] ${kind}\n${stack}\n\n`)
  } catch {
    /* nichts mehr zu tun */
  }
}

function onFatal(kind: string, err: unknown): void {
  writeCrashLog(kind, err)
  try {
    busRef?.push({ cat: 'app', level: 'error', msg: `${kind} abgefangen: ${errMessage(err)} – App läuft weiter`, data: { stack: (err as Error)?.stack } })
    if (crashToasts.allow()) send('toast', { kind: 'error', text: `Interner Fehler abgefangen: ${errMessage(err)} (Details im Log und in crash.log)` })
  } catch {
    /* ignorieren */
  }
}

process.on('uncaughtException', (err) => onFatal('Unbehandelte Ausnahme', err))
process.on('unhandledRejection', (reason) => onFatal('Unbehandelte Promise-Ablehnung', reason))

function send<K extends MainEventName>(event: K, payload: MainEvents[K]): void {
  try {
    if (win && !win.isDestroyed() && rendererReady && !win.webContents.isDestroyed()) win.webContents.send(`evt:${event}`, payload)
  } catch (err) {
    // z. B. Renderer gerade abgestürzt/neu geladen – Daten kommen beim nächsten Takt wieder
    if (event !== 'logs') writeCrashLog(`send(${event})`, err)
  }
  try {
    sideEffects(event, payload)
  } catch (err) {
    writeCrashLog(`sideEffects(${event})`, err)
  }
}

const bus = new LogBus({
  capacity: settings.log.bufferSize,
  flushMs: 250,
  fileDir: settings.log.toFile ? persist.logsDir : null,
  retainDays: settings.log.retainDays,
  onFlush: (batch: LogEntry[], dropped: number) => {
    if (dropped) batch.unshift({ id: -1, t: Date.now(), cat: 'app', level: 'warn', msg: `${dropped} Einträge nur im Puffer/Logdatei (UI-Batch voll)` })
    send('logs', batch)
  }
})
busRef = bus
persist.onNote = (level, msg) => bus.push({ cat: 'app', level, msg })
persist.flushNotes()

// Die Engine wird erst nach dem Öffnen des Fensters geladen: Das Auswerten von WebTorrent
// blockiert den Main-Prozess spürbar. Bis dahin zeigt die Oberfläche „Starte Torrentscope …“,
// und IPC-Aufrufe warten auf `engineReady`.
let engine!: TorrentEngine
let preview!: PreviewServer
let resolveEngine!: () => void
let rejectEngine!: (err: unknown) => void
const engineReady = new Promise<void>((res, rej) => {
  resolveEngine = res
  rejectEngine = rej
})
// Nicht abgefangene Ablehnung vermeiden – der Fehler wird in startEngine() gemeldet
engineReady.catch(() => undefined)

async function startEngine(): Promise<void> {
  try {
    const { TorrentEngine } = await import('./engine/TorrentEngine')
    engine = new TorrentEngine(
      settings,
      persist,
      bus,
      {
        send,
        trash: (p) => shell.trashItem(p)
      },
      { uncleanExit }
    )
    preview = new PreviewServer(engine)
    // Für Messungen/Diagnose über den Node-Inspector (nur im Entwicklungsbetrieb)
    if (!app.isPackaged) Object.assign(globalThis, { __tscope: { app, engine, bus } })
    preview.onError = (msg) => bus.push({ cat: 'app', level: 'warn', msg })
  } catch (err) {
    rejectEngine(err)
    throw err
  }
  try {
    await preview.listen()
    bus.push({ cat: 'app', level: 'info', msg: `Vorschau-Server auf 127.0.0.1:${preview.port}` })
  } catch (err) {
    bus.push({ cat: 'app', level: 'error', msg: `Vorschau-Server konnte nicht starten: ${errMessage(err)} – Vorschau nicht verfügbar` })
  }
  try {
    await engine.init()
  } catch (err) {
    onFatal('Engine-Start', err)
  }
  resolveEngine()
}

// ---------------------------------------------------------------------------
// Nebeneffekte bestimmter Events (Benachrichtigung, Taskleiste, Tray)
// ---------------------------------------------------------------------------

function sideEffects<K extends MainEventName>(event: K, payload: MainEvents[K]): void {
  if (event === 'torrent-done') {
    const p = payload as MainEvents['torrent-done']
    if (settings.notifyOnComplete && Notification.isSupported()) {
      new Notification({ title: 'Download fertig', body: p.name, icon: nativeImage.createFromBuffer(makeIconPng(64, true)) }).show()
    }
    if (settings.openFolderOnComplete && engine) {
      const snap = engine.snapshots().find((s) => s.infoHash === p.infoHash)
      if (snap) void shell.openPath(snap.path)
    }
  } else if (event === 'torrents' && win && !win.isDestroyed()) {
    const list = payload as MainEvents['torrents']
    const active = list.filter((t) => t.status === 'downloading' || t.status === 'stalled' || t.status === 'metadata')
    if (active.length) {
      const wanted = active.reduce((a, t) => a + t.wanted, 0)
      const done = active.reduce((a, t) => a + t.downloaded, 0)
      win.setProgressBar(wanted ? done / wanted : 0)
    } else win.setProgressBar(-1)
  } else if (event === 'stats' && tray) {
    const g = (payload as MainEvents['stats']).global
    tray.setToolTip(`Torrentscope\n↓ ${fmtBytes(g.down)}/s  ↑ ${fmtBytes(g.up)}/s\n${g.peers} Peers`)
  }
}

// ---------------------------------------------------------------------------
// Fenster & Tray
// ---------------------------------------------------------------------------

/** Fenstergröße/-position merken (eigene Datei, damit settings.json schlank bleibt) */
const boundsFile = join(persist.dir, 'window.json')
interface WinState {
  x?: number
  y?: number
  width: number
  height: number
  maximized?: boolean
}
function loadWinState(): WinState {
  const def: WinState = { width: 1480, height: 920 }
  try {
    const s = JSON.parse(readFileSync(boundsFile, 'utf8')) as WinState
    if (!(s.width >= 1000 && s.height >= 640)) return def
    // Nur übernehmen, wenn das Fenster noch auf einem vorhandenen Bildschirm liegt
    if (typeof s.x === 'number' && typeof s.y === 'number') {
      const visible = screen.getAllDisplays().some((d) => {
        const a = d.workArea
        return s.x! + 100 > a.x && s.x! < a.x + a.width - 100 && s.y! >= a.y - 20 && s.y! < a.y + a.height - 100
      })
      if (!visible) return { width: s.width, height: s.height, maximized: s.maximized }
    }
    return s
  } catch {
    return def
  }
}
function trackWinState(w: BrowserWindow): void {
  let timer: NodeJS.Timeout | null = null
  const save = () => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      try {
        if (w.isDestroyed() || w.isMinimized()) return
        const b = w.getNormalBounds()
        writeFileSync(boundsFile, JSON.stringify({ ...b, maximized: w.isMaximized() }))
      } catch {
        /* nicht wichtig */
      }
    }, 500)
  }
  for (const ev of ['resize', 'move', 'maximize', 'unmaximize'] as const) w.on(ev as 'resize', save)
}

function createWindow(): void {
  const ws = loadWinState()
  win = new BrowserWindow({
    width: ws.width,
    height: ws.height,
    ...(typeof ws.x === 'number' && typeof ws.y === 'number' ? { x: ws.x, y: ws.y } : {}),
    minWidth: 1000,
    minHeight: 640,
    backgroundColor: '#0b0b0b',
    title: 'Torrentscope',
    icon: nativeImage.createFromBuffer(makeIconPng(256)),
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(here, '../preload/index.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      plugins: true // Chromium-PDF-Viewer für die Vorschau
    }
  })
  win.once('ready-to-show', () => {
    if (ws.maximized) win?.maximize()
    win?.show()
  })
  trackWinState(win)
  // Renderer abgestürzt: neu laden – die Downloads laufen im Main-Prozess ungestört weiter
  win.webContents.on('render-process-gone', (_e, details) => {
    rendererReady = false
    bus.push({ cat: 'app', level: 'error', msg: `Oberfläche abgestürzt (${details.reason}, Code ${details.exitCode}) – Downloads laufen weiter` })
    writeCrashLog(`Renderer: ${details.reason}`, new Error(`exitCode ${details.exitCode}`))
    if (details.reason === 'clean-exit' || quitting) return
    if (rendererRestarts.allow()) {
      setTimeout(() => {
        if (win && !win.isDestroyed()) loadRenderer(win)
      }, 500)
    } else {
      bus.push({ cat: 'app', level: 'error', msg: 'Oberfläche stürzt wiederholt ab – automatisches Neuladen pausiert (Fenster schließen und über das Tray neu öffnen)' })
    }
  })
  win.webContents.on('unresponsive', () => bus.push({ cat: 'app', level: 'warn', msg: 'Oberfläche reagiert nicht – Downloads laufen weiter' }))
  win.webContents.on('responsive', () => bus.push({ cat: 'app', level: 'info', msg: 'Oberfläche reagiert wieder' }))
  win.webContents.on('preload-error', (_e, path, err) => bus.push({ cat: 'app', level: 'error', msg: `Preload-Fehler (${path}): ${err.message}` }))
  win.webContents.on('did-finish-load', () => {
    rendererReady = true
    while (pendingExternal.length) send('external-add', pendingExternal.shift()!)
  })
  win.on('close', (e) => {
    if (!quitting && settings.minimizeToTray && tray) {
      e.preventDefault()
      win?.hide()
    }
  })
  // Links aus der App im Standardbrowser öffnen
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  loadRenderer(win)
}

const rendererRestarts = new RateLimiter(3, 60_000)

function loadRenderer(w: BrowserWindow): void {
  const p = process.env.ELECTRON_RENDERER_URL ? w.loadURL(process.env.ELECTRON_RENDERER_URL) : w.loadFile(join(here, '../renderer/index.html'))
  p.catch((err) => bus.push({ cat: 'app', level: 'error', msg: `Oberfläche konnte nicht geladen werden: ${errMessage(err)}` }))
}

app.on('child-process-gone', (_e, details) => {
  bus.push({ cat: 'app', level: details.reason === 'clean-exit' ? 'debug' : 'warn', msg: `Hilfsprozess ${details.type} beendet (${details.reason}) – wird von Electron neu gestartet` })
})

function trySafe(label: string, fn: () => void): void {
  try {
    fn()
  } catch (err) {
    onFatal(label, err)
  }
}

function showWindow(): void {
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

function createTray(): void {
  tray = new Tray(nativeImage.createFromBuffer(makeIconPng(32)))
  tray.setToolTip('Torrentscope')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Torrentscope anzeigen', click: showWindow },
      { type: 'separator' },
      { label: 'Alle fortsetzen', click: () => trySafe('Tray', () => engine?.resumeAll()) },
      { label: 'Alle pausieren', click: () => trySafe('Tray', () => engine?.pauseAll()) },
      { type: 'separator' },
      {
        label: 'Beenden',
        click: () => {
          quitting = true
          app.quit()
        }
      }
    ])
  )
  tray.on('click', showWindow)
}

// ---------------------------------------------------------------------------
// Externe Quellen: magnet:-Links / .torrent-Dateien über Kommandozeile
// ---------------------------------------------------------------------------

function sourcesFromArgv(argv: string[]): TorrentSource[] {
  const out: TorrentSource[] = []
  for (const a of argv.slice(1)) {
    if (/^magnet:\?/i.test(a)) out.push({ type: 'magnet', value: a })
    else if (/\.torrent$/i.test(a)) out.push({ type: 'file', value: resolve(a) })
  }
  return out
}

function handleExternal(sources: TorrentSource[]): void {
  for (const s of sources) {
    if (rendererReady) send('external-add', s)
    else pendingExternal.push(s)
  }
}

app.on('second-instance', (_e, argv) => {
  showWindow()
  handleExternal(sourcesFromArgv(argv))
})

// ---------------------------------------------------------------------------
// Zwischenablage überwachen
// ---------------------------------------------------------------------------

let lastClipboard = ''
async function watchClipboard(): Promise<void> {
  try {
    lastClipboard = (await clipboard.readText()).trim()
  } catch {
    /* ignorieren */
  }
  setInterval(async () => {
    try {
      if (!settings.watchClipboard) return
      const text = (await clipboard.readText()).trim()
      if (text === lastClipboard) return
      lastClipboard = text
      if (/^magnet:\?xt=urn:bt[im]h:/i.test(text)) {
        bus.push({ cat: 'app', level: 'info', msg: 'Magnet-Link in der Zwischenablage erkannt' })
        send('clipboard-magnet', text)
      }
    } catch {
      /* Zwischenablage gerade von anderem Programm belegt */
    }
  }, 1500).unref()
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------

function toCsv(entries: LogEntry[]): string {
  const esc = (v: unknown) => {
    const s = v === undefined || v === null ? '' : String(v)
    return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const head = ['id', 'zeit', 'kategorie', 'stufe', 'infoHash', 'nachricht', 'op', 'piece', 'offset', 'laenge', 'dateien', 'ms', 'grund', 'peer', 'richtung', 'wire_typ']
  const rows = entries.map((e) =>
    [
      e.id,
      new Date(e.t).toISOString(),
      e.cat,
      e.level,
      e.ih,
      e.msg,
      e.disk?.op,
      e.disk?.piece ?? e.wire?.piece,
      e.disk?.offset ?? e.wire?.offset,
      e.disk?.length ?? e.wire?.length,
      e.disk?.files.map((f) => `${f.path}@${f.offset}+${f.length}`).join(' | '),
      e.disk?.ms.toFixed(3),
      e.disk?.reason,
      e.disk?.peer ?? e.wire?.peer,
      e.wire?.dir,
      e.wire?.type
    ]
      .map(esc)
      .join(',')
  )
  return [head.join(','), ...rows].join('\n')
}

const handlers: InvokeApi = {
  async getInitialState() {
    return { torrents: engine.snapshots(), settings, global: engine.globalInfo(), previewBase: preview.base }
  },
  inspect: (source) => engine.inspect(source),
  add: (req) => engine.add(req),
  async pause(ids) {
    engine.pause(ids)
  },
  async resume(ids) {
    engine.resume(ids)
  },
  async pauseAll() {
    engine.pauseAll()
  },
  async resumeAll() {
    engine.resumeAll()
  },
  remove: (ids, del) => engine.remove(ids, del),
  recheck: (ids) => engine.recheck(ids),
  move: (ids, dir) => engine.move(ids, dir),
  async setFilePriorities(id, prios) {
    engine.setFilePriorities(id, prios)
  },
  async setSequential(id, on) {
    engine.setSequential(id, on)
  },
  async setCategory(ids, c) {
    engine.setCategory(ids, c)
  },
  async setTags(id, tags) {
    engine.setTags(id, tags)
  },
  async addPeer(id, addr) {
    return engine.addPeer(id, addr)
  },
  async retryNow(ids) {
    engine.retryNow(ids)
  },
  async resetCountryStats() {
    engine.resetCountryStats()
  },
  async queueMove(id, dir) {
    engine.queueMove(id, dir)
  },
  async getDetail(id, parts) {
    return engine.detail(id, Array.isArray(parts) ? parts : undefined)
  },
  async getHistory(id) {
    return engine.history(id)
  },
  async getLogs(q: LogQuery) {
    return bus.query(q)
  },
  async clearLogs() {
    bus.clear()
  },
  async exportLogs(format, q) {
    const res = await dialog.showSaveDialog(win!, {
      title: 'Logs exportieren',
      defaultPath: `torrentscope-log-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.${format === 'csv' ? 'csv' : 'ndjson'}`,
      filters: format === 'csv' ? [{ name: 'CSV', extensions: ['csv'] }] : [{ name: 'NDJSON', extensions: ['ndjson', 'jsonl'] }]
    })
    if (res.canceled || !res.filePath) return null
    const entries = bus.query(q)
    writeFileSync(res.filePath, format === 'csv' ? toCsv(entries) : entries.map((e) => JSON.stringify(e)).join('\n'))
    bus.push({ cat: 'app', level: 'info', msg: `${entries.length} Log-Einträge exportiert nach ${res.filePath}` })
    return res.filePath
  },
  async openLogFolder() {
    await shell.openPath(persist.logsDir)
  },
  async openPath(p) {
    const err = await shell.openPath(p)
    if (err) send('toast', { kind: 'error', text: err })
  },
  async showInFolder(p) {
    shell.showItemInFolder(p)
  },
  async chooseDirectory(defaultPath) {
    const res = await dialog.showOpenDialog(win!, {
      title: 'Speicherort wählen',
      defaultPath: defaultPath || settings.downloadDir,
      properties: ['openDirectory', 'createDirectory', 'promptToCreate']
    })
    return res.canceled ? null : res.filePaths[0]
  },
  async chooseTorrentFiles() {
    const res = await dialog.showOpenDialog(win!, {
      title: '.torrent-Dateien öffnen',
      filters: [{ name: 'Torrent', extensions: ['torrent'] }],
      properties: ['openFile', 'multiSelections']
    })
    return res.canceled ? [] : res.filePaths
  },
  async chooseFileOrFolder(kind) {
    const res = await dialog.showOpenDialog(win!, {
      title: kind === 'file' ? 'Datei wählen' : 'Ordner wählen',
      properties: [kind === 'file' ? 'openFile' : 'openDirectory']
    })
    return res.canceled ? null : res.filePaths[0]
  },
  async chooseSaveTorrent(defaultName) {
    const res = await dialog.showSaveDialog(win!, {
      title: '.torrent speichern',
      defaultPath: defaultName.endsWith('.torrent') ? defaultName : `${defaultName}.torrent`,
      filters: [{ name: 'Torrent', extensions: ['torrent'] }]
    })
    return res.canceled ? null : (res.filePath ?? null)
  },
  async diskSpace(p) {
    // Nächsten existierenden Elternordner prüfen
    let dir = resolve(p)
    for (let i = 0; i < 20; i++) {
      try {
        const st = statfsSync(dir)
        return { free: st.bavail * st.bsize, total: st.blocks * st.bsize }
      } catch {
        const parent = resolve(dir, '..')
        if (parent === dir) break
        dir = parent
      }
    }
    return null
  },
  async getSettings() {
    return settings
  },
  async setSettings(patch) {
    settings = {
      ...settings,
      ...patch,
      schedule: { ...settings.schedule, ...(patch.schedule ?? {}) },
      log: { ...settings.log, ...(patch.log ?? {}) }
    }
    settings.log.bufferSize = clampLogBuffer(settings.log.bufferSize)
    persist.saveSettings(settings)
    bus.setFileSink(settings.log.toFile ? persist.logsDir : null, settings.log.retainDays)
    await engine.updateSettings(settings)
    bus.push({ cat: 'app', level: 'info', msg: `Einstellungen geändert: ${Object.keys(patch).join(', ')}` })
    send('settings-changed', settings)
    return settings
  },
  createTorrent: (req) => engine.createTorrent(req),
  async previewUrl(id, index) {
    const d = engine.detail(id)
    return preview.url(id, index, d?.files[index]?.name ?? '')
  },
  async copyText(text) {
    lastClipboard = text.trim()
    await clipboard.writeText(text)
  },
  async reportError(msg, stack) {
    bus.push({ cat: 'app', level: 'error', msg: `Oberfläche: ${String(msg).slice(0, 2000)}`, data: stack ? { stack: String(stack).slice(0, 8000) } : undefined })
  },
  async registerMagnetHandler() {
    const ok = app.isPackaged
      ? app.setAsDefaultProtocolClient('magnet')
      : app.setAsDefaultProtocolClient('magnet', process.execPath, [resolve(process.argv[1] ?? '.')])
    bus.push({ cat: 'app', level: ok ? 'info' : 'warn', msg: ok ? 'Als Standard-App für magnet:-Links registriert' : 'Registrierung für magnet:-Links fehlgeschlagen' })
    return ok
  }
}

for (const [channel, fn] of Object.entries(handlers)) {
  ipcMain.handle(channel, async (_e, ...args: unknown[]) => {
    try {
      await engineReady
      return await (fn as (...a: unknown[]) => unknown)(...args)
    } catch (err) {
      bus.push({ cat: 'app', level: 'error', msg: `${channel}: ${(err as Error).message}` })
      throw err
    }
  })
}

// ---------------------------------------------------------------------------
// Start / Ende
// ---------------------------------------------------------------------------

/** RAM/CPU der eigenen Prozesse: alle 5 s fürs Dashboard, jede Minute ins Log, Warnung bei sehr großem Heap */
function startResourceMonitor(): void {
  let n = 0
  let lastWarn = 0
  setInterval(() => {
    try {
      const metrics = app.getAppMetrics()
      const mb = (kb: number) => Math.round(kb / 1024)
      const sum = (f: (m: Electron.ProcessMetric) => number, type?: string) =>
        metrics.filter((m) => !type || m.type === type).reduce((a, m) => a + f(m), 0)
      const heapMB = Math.round(process.memoryUsage().heapUsed / 1048576)
      const stats = {
        totalMB: mb(sum((m) => m.memory.workingSetSize)),
        mainMB: mb(sum((m) => m.memory.workingSetSize, 'Browser')),
        rendererMB: mb(sum((m) => m.memory.workingSetSize, 'Tab')),
        heapMB,
        cpu: Math.round(sum((m) => m.cpu.percentCPUUsage) * 10) / 10
      }
      if (engine) engine.processStats = stats
      if (++n % 12 === 0) {
        bus.push({
          cat: 'app',
          level: 'debug',
          msg: `Ressourcen: ${stats.totalMB} MB RAM gesamt (Main ${stats.mainMB} MB, Heap ${heapMB} MB, Oberfläche ${stats.rendererMB} MB) · CPU ${stats.cpu} %`,
          data: { ...stats }
        })
      }
      if (heapMB > 1536 && Date.now() - lastWarn > 10 * 60_000) {
        lastWarn = Date.now()
        bus.push({ cat: 'app', level: 'warn', msg: `Hoher Speicherverbrauch: JS-Heap ${heapMB} MB – ggf. Log-Puffer in den Einstellungen verkleinern` })
      }
    } catch {
      /* Messung ist optional */
    }
  }, 5000).unref?.()
}

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null)
  bus.push({ cat: 'app', level: 'info', msg: `Torrentscope startet · Daten: ${app.getPath('userData')}` })
  // Fenster zuerst. Das Laden der Engine blockiert den Main-Prozess, deshalb erst starten,
  // wenn das Fenster sichtbar ist (spätestens nach 1,5 s, z. B. wenn es nie angezeigt wird)
  createWindow()
  createTray()
  await new Promise<void>((res) => {
    win?.once('show', () => res())
    setTimeout(res, 1500)
  })
  try {
    await startEngine()
  } catch (err) {
    onFatal('Engine-Start', err)
  }
  void watchClipboard()
  startResourceMonitor()
  handleExternal(sourcesFromArgv(process.argv))
})

app.on('open-url', (e, url) => {
  e.preventDefault()
  handleExternal([{ type: 'magnet', value: url }])
})

let shutdownDone = false
app.on('before-quit', (e) => {
  quitting = true
  if (shutdownDone) return
  e.preventDefault()
  void (async () => {
    try {
      // Hartes Zeitlimit: Beenden darf nie hängen bleiben
      if (engine) await Promise.race([engine.shutdown(), new Promise((r) => setTimeout(r, 8000))])
    } catch (err) {
      writeCrashLog('Beenden', err)
    } finally {
      try {
        bus.dispose()
        preview?.close()
      } catch {
        /* ignorieren */
      }
      persist.markStopped()
      shutdownDone = true
      app.quit()
    }
  })()
})

app.on('window-all-closed', () => {
  if (!settings.minimizeToTray) app.quit()
})
