// Gemeinsame Typen für Main-Prozess, Preload und Renderer.

// ---------- Logging ----------

export type LogCategory = 'disk' | 'wire' | 'torrent' | 'net' | 'app'
export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

/** Warum ein Lese- bzw. Schreibvorgang passiert ist. */
export type DiskReason = 'download' | 'upload' | 'verify' | 'stream' | 'other'

export interface DiskFileSpan {
  /** Pfad der Datei relativ zum Speicherort */
  path: string
  /** Offset innerhalb der Datei */
  offset: number
  length: number
}

export interface DiskOpInfo {
  op: 'read' | 'write'
  piece: number
  /** Offset innerhalb des Pieces */
  offset: number
  length: number
  /** Betroffene Dateien (ein Piece kann mehrere Dateien überspannen) */
  files: DiskFileSpan[]
  /** Dauer der Operation in Millisekunden */
  ms: number
  reason: DiskReason
  /** Peer, an den hochgeladen wurde (bei reason = upload) */
  peer?: string
  error?: string
  /** Wiederholungsversuch (1 … n) nach vorübergehendem Fehler; dann ist dies kein abgeschlossener Zugriff */
  retry?: number
}

export interface WireInfo {
  peer: string
  dir: 'in' | 'out'
  type: string
  piece?: number
  offset?: number
  length?: number
}

export interface LogEntry {
  id: number
  /** Unix-Zeit in ms (mit Nachkommastellen über performance.now) */
  t: number
  cat: LogCategory
  level: LogLevel
  /** infoHash des Torrents, falls zugehörig */
  ih?: string
  msg: string
  disk?: DiskOpInfo
  wire?: WireInfo
  data?: Record<string, unknown>
}

export interface LogQuery {
  cats?: LogCategory[]
  minLevel?: LogLevel
  ih?: string
  text?: string
  limit?: number
}

// ---------- Torrents ----------

export type TorrentStatus =
  | 'metadata' // wartet auf Metadaten (Magnet)
  | 'checking' // prüft vorhandene Daten
  | 'downloading'
  | 'stalled' // aktiv, aber keine Peers / kein Durchsatz
  | 'seeding'
  | 'done' // fertig, Seeding gestoppt
  | 'paused'
  | 'queued'
  | 'retrying' // vorübergehender Fehler, automatischer Neustart geplant
  | 'error'

/** 0 = überspringen, 1 = niedrig, 2 = normal, 3 = hoch */
export type FilePriority = 0 | 1 | 2 | 3

export interface TorrentSnapshot {
  infoHash: string
  name: string
  magnetURI: string
  path: string
  status: TorrentStatus
  statusText?: string
  progress: number
  downloaded: number
  uploaded: number
  /** Gesamtgröße der ausgewählten Dateien */
  wanted: number
  length: number
  downloadSpeed: number
  uploadSpeed: number
  ratio: number
  /** Restzeit in ms, Infinity wenn unbekannt */
  eta: number
  numPeers: number
  numSeeds: number
  addedAt: number
  completedAt?: number
  category: string
  tags: string[]
  sequential: boolean
  queuePos: number
  error?: string
  /** Automatisch pausiert (z. B. Speicherplatz knapp) – setzt von selbst fort */
  autoPaused?: boolean
  hasMetadata: boolean
  numPieces: number
  pieceLength: number
}

export interface FileInfo {
  index: number
  path: string
  name: string
  length: number
  downloaded: number
  progress: number
  priority: FilePriority
  /** Absoluter Pfad auf der Platte */
  absPath: string
  mime: string
}

export interface PeerInfo {
  id: string
  address: string
  port: number
  country?: string
  client: string
  type: string
  progress: number
  downloadSpeed: number
  uploadSpeed: number
  downloaded: number
  uploaded: number
  /** z. B. "D U i c" im Stil von qBittorrent */
  flags: string
  amChoking: boolean
  amInterested: boolean
  peerChoking: boolean
  peerInterested: boolean
  requests: number
}

export interface TrackerInfo {
  url: string
  status: 'ok' | 'error' | 'pending'
  seeders?: number
  leechers?: number
  lastAnnounce?: number
  message?: string
}

/** Teile der Detailansicht, die berechnet werden sollen (Rest bleibt leer) */
export type DetailPart = 'files' | 'peers' | 'pieces' | 'trackers'

export interface TorrentDetail {
  infoHash: string
  name: string
  comment?: string
  createdBy?: string
  created?: number
  private: boolean
  announce: string[]
  files: FileInfo[]
  peers: PeerInfo[]
  trackers: TrackerInfo[]
  /** Pro Piece: 0 fehlt, 1 vorhanden, 2 wird geladen, 3 Hash-Fehler, 4 nicht ausgewählt (leer, wenn nicht angefordert) */
  pieces: Uint8Array
  /** Pro Piece: wie viele verbundene Peers es haben */
  availability: Uint16Array
  /** Durchschnittliche Verfügbarkeit im Schwarm (Kopien) */
  distributedCopies: number
  dht: { enabled: boolean; nodes: number }
  diskTotals: DiskTotals
  hashFailures: number
}

export interface DiskTotals {
  bytesRead: number
  bytesWritten: number
  readOps: number
  writeOps: number
  errors: number
  /** Wiederholte Disk-Zugriffe nach vorübergehenden Fehlern */
  retries: number
  /** Wie oft die Dateien nach einem Öffnungsfehler neu geöffnet wurden */
  reopens?: number
}

export interface StatSample {
  t: number
  down: number
  up: number
  peers: number
  /** Bytes pro Sekunde */
  diskRead: number
  diskWrite: number
  readOps: number
  writeOps: number
  /** Ø Dauer der Disk-Operationen in diesem Intervall (ms) */
  diskMs: number
}

export interface StatsTick {
  global: StatSample
  perTorrent: Record<string, StatSample>
}

export interface GlobalInfo {
  port: number
  dhtNodes: number
  totalDownloaded: number
  totalUploaded: number
  todayDownloaded: number
  todayUploaded: number
  freeSpace?: number
  logRate: number
  utpAvailable: boolean
  countries: Record<string, number>
  /** Kumulierte Peer-Verbindungen je Land über alle Sitzungen (jede Verbindung zählt einmal) */
  countryConnections: Record<string, number>
  /** Seit wann die kumulierte Länderzählung läuft (ms) */
  countryConnectionsSince: number
  limits: { down: number; up: number; alt: boolean; noUpload?: boolean }
  /** Ressourcenverbrauch von Torrentscope selbst */
  proc?: ProcessStats
}

export interface ProcessStats {
  /** Arbeitsspeicher aller Prozesse (MB) */
  totalMB: number
  mainMB: number
  rendererMB: number
  /** JS-Heap des Main-Prozesses (MB) */
  heapMB: number
  /** CPU aller Prozesse in % eines Kerns */
  cpu: number
}

// ---------- Hinzufügen ----------

export type TorrentSource =
  | { type: 'magnet'; value: string }
  | { type: 'file'; value: string }
  | { type: 'url'; value: string }

export interface InspectedTorrent {
  infoHash: string
  name: string
  length: number
  files: { path: string; length: number }[]
  comment?: string
  createdBy?: string
  private: boolean
  announce: string[]
  pieceLength: number
  numPieces: number
  /** Pfad zur lokalen .torrent-Kopie (bei URL-Quellen heruntergeladen) */
  torrentFile?: string
  alreadyAdded: boolean
}

export interface AddRequest {
  source: TorrentSource
  savePath: string
  /** Priorität pro Datei, Index wie in InspectedTorrent.files */
  priorities?: FilePriority[]
  /** Bei Magnet: nach Erhalt der Metadaten Dateiauswahl anzeigen */
  selectAfterMetadata?: boolean
  category?: string
  tags?: string[]
  sequential?: boolean
  paused?: boolean
}

export interface CreateTorrentRequest {
  input: string
  name?: string
  announce: string[]
  comment?: string
  private: boolean
  pieceLength?: number
  outFile: string
  seed: boolean
}

// ---------- Einstellungen ----------

export interface Settings {
  downloadDir: string
  askSaveLocation: boolean
  recentDirs: string[]
  completedDir: string
  moveOnComplete: boolean
  /** KiB/s, 0 = unbegrenzt */
  downloadLimit: number
  uploadLimit: number
  schedule: {
    enabled: boolean
    from: string
    to: string
    days: number[]
    downloadLimit: number
    uploadLimit: number
  }
  maxActiveDownloads: number
  torrentPort: number
  dht: boolean
  lsd: boolean
  utp: boolean
  natUpnp: boolean
  /** Höchstzahl gleichzeitiger Peer-Verbindungen pro Torrent (WebTorrent-Standard: 55) */
  maxConnsPerTorrent: number
  /** Zusätzliche öffentliche Tracker für nicht-private Torrents (mehr Peers bei Magnet-Links) */
  extraTrackersEnabled: boolean
  extraTrackers: string[]
  /** Nach Abschluss alle Pieces noch einmal von der Platte lesen und prüfen */
  verifyOnComplete: boolean
  /**
   * Nur herunterladen: keine Pieces an andere Peers ausliefern und fertige Torrents nicht seeden.
   * Die eigene IP bleibt im Schwarm sichtbar (Tracker, DHT, Verbindungen).
   */
  downloadOnly: boolean
  /** 0 = aus */
  seedRatioLimit: number
  /** Minuten, 0 = aus */
  seedTimeLimit: number
  notifyOnComplete: boolean
  openFolderOnComplete: boolean
  soundOnComplete: boolean
  watchClipboard: boolean
  minimizeToTray: boolean
  /** RAM-Cache in Pieces. 0 = jeder Lesevorgang geht auf die Platte (und wird geloggt) */
  storeCacheSlots: number
  /** Downloads automatisch pausieren, wenn auf dem Ziellaufwerk weniger als so viele MB frei sind (0 = aus) */
  minFreeSpaceMB: number
  categories: string[]
  log: {
    disk: boolean
    wire: boolean
    /** request/piece/cancel/have pro Block loggen */
    wireBlocks: boolean
    dht: boolean
    bufferSize: number
    toFile: boolean
    retainDays: number
  }
}

/** Bekannte, stabile öffentliche UDP-Tracker */
export const DEFAULT_EXTRA_TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.demonii.com:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://explodie.org:6969/announce'
]

/** Höchstzahl der Log-Einträge im Speicher (Ringpuffer in Main und Oberfläche). Die Logdatei enthält weiterhin alles. */
export const LOG_BUFFER_MAX = 5000
export const LOG_BUFFER_MIN = 500

/** Begrenzt die Größe des Log-Puffers auf LOG_BUFFER_MIN … LOG_BUFFER_MAX */
export function clampLogBuffer(n: unknown): number {
  const v = typeof n === 'number' && Number.isFinite(n) ? Math.floor(n) : LOG_BUFFER_MAX
  return Math.min(LOG_BUFFER_MAX, Math.max(LOG_BUFFER_MIN, v))
}

/** Höchstzahl der Pieces im RAM-Cache. Ein Slot ist ein ganzes Piece (oft 4–16 MB, teils mehr). */
export const CACHE_SLOTS_MAX = 50

/** Begrenzt den RAM-Cache für Pieces auf 0 … CACHE_SLOTS_MAX */
export function clampCacheSlots(n: unknown): number {
  const v = typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : 0
  return Math.min(CACHE_SLOTS_MAX, Math.max(0, v))
}

export const DEFAULT_CATEGORIES = ['Filme', 'Serien', 'Musik', 'Software', 'Linux-ISOs', 'Sonstiges']

// ---------- Events Main → Renderer ----------

export interface ToastMessage {
  kind: 'info' | 'success' | 'warn' | 'error'
  text: string
}

export interface MainEvents {
  torrents: TorrentSnapshot[]
  stats: StatsTick
  logs: LogEntry[]
  global: GlobalInfo
  'needs-file-selection': InspectedTorrent
  'external-add': TorrentSource
  'clipboard-magnet': string
  'torrent-done': { infoHash: string; name: string }
  toast: ToastMessage
  'settings-changed': Settings
}

export type MainEventName = keyof MainEvents
