import { create } from 'zustand'
import { loadPref, savePref } from '@/lib/prefs'
import { LOG_BUFFER_MAX, clampLogBuffer } from '@shared/types'
import type {
  GlobalInfo,
  InspectedTorrent,
  LogEntry,
  Settings,
  StatSample,
  StatsTick,
  TorrentSnapshot,
  TorrentSource,
  ToastMessage
} from '@shared/types'

export type View = 'torrents' | 'dashboard' | 'logs' | 'create' | 'settings'
export type Filter = 'all' | 'active' | 'downloading' | 'seeding' | 'done' | 'paused' | 'queued' | 'error' | `cat:${string}`

export interface Toast extends ToastMessage {
  id: number
  action?: { label: string; run: () => void }
}

export interface PreviewTarget {
  ih: string
  index: number
  name: string
  mime: string
  url: string
  absPath: string
}

const HISTORY = 3600

interface AppState {
  ready: boolean
  torrents: TorrentSnapshot[]
  settings: Settings | null
  global: GlobalInfo | null
  previewBase: string
  view: View
  filter: Filter
  search: string
  selected: string[]
  focused: string | null
  globalHistory: StatSample[]
  torrentHistory: Record<string, StatSample[]>
  lastStats: StatsTick | null
  toasts: Toast[]
  addDialog: { open: boolean; source?: TorrentSource; mode?: 'magnet' | 'file' | 'url' }
  fileSelect: InspectedTorrent | null
  preview: PreviewTarget | null
  logVersion: number
  logsPaused: boolean
  /** Übersicht der Tastenkürzel offen */
  shortcutsOpen: boolean

  set: (patch: Partial<AppState>) => void
  select: (id: string, mode: 'single' | 'toggle' | 'range', ordered: string[]) => void
  toast: (t: Omit<Toast, 'id'>, ms?: number) => void
  dismissToast: (id: number) => void
}

let toastId = 1

export const useApp = create<AppState>((set, get) => ({
  ready: false,
  torrents: [],
  settings: null,
  global: null,
  previewBase: '',
  view: loadPref<View>('view', 'torrents', (v) => ['torrents', 'dashboard', 'logs', 'create', 'settings'].includes(v as string)),
  filter: loadPref<Filter>('filter', 'all'),
  shortcutsOpen: false,
  search: '',
  selected: [],
  focused: null,
  globalHistory: [],
  torrentHistory: {},
  lastStats: null,
  toasts: [],
  addDialog: { open: false },
  fileSelect: null,
  preview: null,
  logVersion: 0,
  logsPaused: false,

  set: (patch) => set(patch),

  select: (id, mode, ordered) => {
    const { selected, focused } = get()
    if (mode === 'single') return set({ selected: [id], focused: id })
    if (mode === 'toggle') {
      const has = selected.includes(id)
      return set({ selected: has ? selected.filter((s) => s !== id) : [...selected, id], focused: id })
    }
    const a = ordered.indexOf(focused ?? id)
    const b = ordered.indexOf(id)
    const [s, e] = a < b ? [a, b] : [b, a]
    set({ selected: ordered.slice(Math.max(0, s), e + 1), focused: id })
  },

  toast: (t, ms = 5000) => {
    const id = toastId++
    set({ toasts: [...get().toasts, { ...t, id }] })
    setTimeout(() => get().dismissToast(id), ms)
  },
  dismissToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) })
}))

// ---------------------------------------------------------------------------
// Log-Puffer: bewusst außerhalb von React-State (höchstens LOG_BUFFER_MAX Einträge)
// ---------------------------------------------------------------------------

export const logStore = {
  entries: [] as LogEntry[],
  capacity: LOG_BUFFER_MAX,
  received: 0
}

function appendLogs(batch: LogEntry[]): void {
  const buf = logStore.entries
  for (const e of batch) buf.push(e)
  logStore.received += batch.length
  // in Blöcken kürzen, damit nicht bei jedem Batch das Array verschoben wird
  if (buf.length > logStore.capacity * 1.1) buf.splice(0, buf.length - logStore.capacity)
  if (!useApp.getState().logsPaused) useApp.setState((s) => ({ logVersion: s.logVersion + 1 }))
}

// ---------------------------------------------------------------------------
// Verbindung zum Main-Prozess
// ---------------------------------------------------------------------------

let initialized = false

export async function initApp(): Promise<void> {
  if (initialized) return
  initialized = true
  const api = window.api
  const st = useApp.setState

  // Quellen beim Start (magnet:-Link/.torrent per Kommandozeile) können eintreffen, während
  // getInitialState() noch auf die Engine wartet. Der Preload puffert nichts, daher den
  // Listener sofort anmelden und Quellen bis zum Ende der Initialisierung sammeln.
  const earlyExternal: TorrentSource[] = []
  let initDone = false
  api.on('external-add', (source) => {
    if (initDone) void addSource(source)
    else earlyExternal.push(source)
  })

  const init = await api.getInitialState()
  logStore.capacity = clampLogBuffer(init.settings.log.bufferSize)
  logStore.entries = await api.getLogs({ limit: logStore.capacity })
  const gh = await api.getHistory(null)
  st({
    ready: true,
    torrents: init.torrents,
    settings: init.settings,
    global: init.global,
    previewBase: init.previewBase,
    globalHistory: gh.slice(-HISTORY),
    logVersion: 1
  })

  api.on('torrents', (torrents) => {
    const { selected, focused } = useApp.getState()
    const ids = new Set(torrents.map((t) => t.infoHash))
    st({
      torrents,
      selected: selected.filter((s) => ids.has(s)),
      focused: focused && ids.has(focused) ? focused : null
    })
  })
  api.on('stats', (tick) => {
    const s = useApp.getState()
    const gh = s.globalHistory.length >= HISTORY ? s.globalHistory.slice(1) : s.globalHistory.slice()
    gh.push(tick.global)
    // Verlauf nur für den fokussierten Torrent fortschreiben (nur die Detailansicht braucht ihn).
    // Andere werden beim Fokussieren per loadTorrentHistory vom Main-Prozess geholt.
    const th: Record<string, StatSample[]> = {}
    const ih = s.focused
    const sample = ih ? tick.perTorrent[ih] : undefined
    if (ih && sample) {
      const prev = s.torrentHistory[ih] ?? []
      const next = prev.length >= HISTORY ? prev.slice(1) : prev.slice()
      next.push(sample)
      th[ih] = next
    }
    st({ globalHistory: gh, torrentHistory: th, lastStats: tick })
  })
  api.on('global', (global) => st({ global }))
  api.on('logs', appendLogs)
  api.on('settings-changed', (settings) => {
    logStore.capacity = clampLogBuffer(settings.log.bufferSize)
    st({ settings })
  })
  api.on('toast', (t) => useApp.getState().toast(t))
  api.on('needs-file-selection', (info) => st({ fileSelect: info }))
  api.on('clipboard-magnet', (magnet) => {
    useApp.getState().toast(
      {
        kind: 'info',
        text: 'Magnet-Link in der Zwischenablage erkannt',
        action: { label: 'Hinzufügen', run: () => void addSource({ type: 'magnet', value: magnet }) }
      },
      12_000
    )
  })
  api.on('torrent-done', ({ infoHash, name }) => {
    const t = useApp.getState().torrents.find((x) => x.infoHash === infoHash)
    useApp.getState().toast(
      { kind: 'success', text: `Fertig: ${name}`, action: t ? { label: 'Ordner öffnen', run: () => void window.api.openPath(t.path) } : undefined },
      10_000
    )
    if (useApp.getState().settings?.soundOnComplete) playChime()
  })
  initDone = true
  for (const source of earlyExternal.splice(0)) void addSource(source)
}

// Ansicht und Filter beim nächsten Start wiederherstellen
useApp.subscribe((s, prev) => {
  if (s.view !== prev.view) savePref('view', s.view)
  if (s.filter !== prev.filter) savePref('filter', s.filter)
})

/** Torrent-Verlauf vom Main-Prozess nachladen (z. B. beim Öffnen der Details) */
export async function loadTorrentHistory(ih: string): Promise<void> {
  const hist = await window.api.getHistory(ih)
  const s = useApp.getState()
  const live = s.torrentHistory[ih] ?? []
  // Lücken vermeiden: gespeicherte Historie + neuere Live-Samples
  const lastT = hist.at(-1)?.t ?? 0
  useApp.setState({ torrentHistory: { ...s.torrentHistory, [ih]: [...hist, ...live.filter((x) => x.t > lastT)].slice(-HISTORY) } })
}

let chimeUrl: string | null = null

/**
 * Dreiklang als WAV im Speicher erzeugen. Früher wurde dafür bei jedem fertigen Torrent ein
 * neuer AudioContext angelegt – das öffnet unter Windows das Audiogerät synchron und hat die
 * Oberfläche gemessen ~0,7 s eingefroren. Ein <audio>-Element spielt asynchron ab.
 */
export function chimeWav(rate = 22050): Uint8Array {
  const notes = [660, 880, 1320]
  const len = Math.ceil(rate * (0.24 + 0.4))
  const pcm = new Int16Array(len)
  notes.forEach((f, n) => {
    const start = Math.floor(n * 0.12 * rate)
    for (let i = 0; i < 0.4 * rate && start + i < len; i++) {
      const t = i / rate
      // Hüllkurve wie zuvor: 20 ms Anstieg auf 0,15, dann exponentiell bis 0,35 s abklingen
      const env = t < 0.02 ? 0.15 * (t / 0.02) : t < 0.35 ? 0.15 * Math.pow(0.0001 / 0.15, (t - 0.02) / 0.33) : 0
      pcm[start + i] = Math.max(-32768, Math.min(32767, pcm[start + i] + Math.sin(2 * Math.PI * f * t) * env * 32767))
    }
  })
  const out = new Uint8Array(44 + pcm.byteLength)
  const v = new DataView(out.buffer)
  const str = (o: number, x: string) => [...x].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)))
  str(0, 'RIFF')
  v.setUint32(4, 36 + pcm.byteLength, true)
  str(8, 'WAVE')
  str(12, 'fmt ')
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true)
  v.setUint16(22, 1, true)
  v.setUint32(24, rate, true)
  v.setUint32(28, rate * 2, true)
  v.setUint16(32, 2, true)
  v.setUint16(34, 16, true)
  str(36, 'data')
  v.setUint32(40, pcm.byteLength, true)
  out.set(new Uint8Array(pcm.buffer), 44)
  return out
}

function playChime(): void {
  try {
    chimeUrl ??= URL.createObjectURL(new Blob([chimeWav() as BlobPart], { type: 'audio/wav' }))
    void new Audio(chimeUrl).play().catch(() => {})
  } catch {
    /* kein Audio */
  }
}

/** Quelle hinzufügen – ohne Dialog, wenn „nach Speicherort fragen“ aus ist */
export async function addSource(source: TorrentSource): Promise<void> {
  const s = useApp.getState().settings
  if (s && !s.askSaveLocation && source.type !== 'url') {
    try {
      await window.api.add({ source, savePath: s.downloadDir, selectAfterMetadata: false })
      useApp.getState().toast({ kind: 'success', text: 'Torrent hinzugefügt' })
    } catch (e) {
      useApp.getState().toast({ kind: 'error', text: (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') })
    }
    return
  }
  useApp.setState({ addDialog: { open: true, source } })
}
