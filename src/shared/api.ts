import type {
  AddRequest,
  CreateTorrentRequest,
  DetailPart,
  FilePriority,
  GlobalInfo,
  InspectedTorrent,
  LogEntry,
  LogQuery,
  MainEventName,
  MainEvents,
  Settings,
  StatSample,
  TorrentDetail,
  TorrentSnapshot,
  TorrentSource
} from './types'

/** Alle Aufrufe Renderer → Main (ipcRenderer.invoke). */
export interface InvokeApi {
  getInitialState(): Promise<{ torrents: TorrentSnapshot[]; settings: Settings; global: GlobalInfo; previewBase: string }>
  inspect(source: TorrentSource): Promise<InspectedTorrent>
  add(req: AddRequest): Promise<{ infoHash: string }>
  pause(ids: string[]): Promise<void>
  resume(ids: string[]): Promise<void>
  pauseAll(): Promise<void>
  resumeAll(): Promise<void>
  remove(ids: string[], deleteFiles: boolean): Promise<void>
  recheck(ids: string[]): Promise<void>
  move(ids: string[], dir: string): Promise<void>
  setFilePriorities(id: string, priorities: Record<number, FilePriority>): Promise<void>
  setSequential(id: string, on: boolean): Promise<void>
  setCategory(ids: string[], category: string): Promise<void>
  setTags(id: string, tags: string[]): Promise<void>
  queueMove(id: string, dir: 'up' | 'down' | 'top' | 'bottom'): Promise<void>
  getDetail(id: string, parts?: DetailPart[]): Promise<TorrentDetail | null>
  getHistory(id: string | null): Promise<StatSample[]>
  getLogs(q: LogQuery): Promise<LogEntry[]>
  clearLogs(): Promise<void>
  exportLogs(format: 'ndjson' | 'csv', q: LogQuery): Promise<string | null>
  openLogFolder(): Promise<void>
  openPath(p: string): Promise<void>
  showInFolder(p: string): Promise<void>
  chooseDirectory(defaultPath?: string): Promise<string | null>
  chooseTorrentFiles(): Promise<string[]>
  chooseFileOrFolder(kind: 'file' | 'folder'): Promise<string | null>
  chooseSaveTorrent(defaultName: string): Promise<string | null>
  diskSpace(p: string): Promise<{ free: number; total: number } | null>
  getSettings(): Promise<Settings>
  setSettings(patch: Partial<Settings>): Promise<Settings>
  createTorrent(req: CreateTorrentRequest): Promise<{ magnetURI: string; infoHash: string; torrentFile: string }>
  previewUrl(id: string, fileIndex: number): Promise<string>
  copyText(text: string): Promise<void>
  /** Fehler aus der Oberfläche in den Log schreiben */
  reportError(msg: string, stack?: string): Promise<void>
  registerMagnetHandler(): Promise<boolean>
  addPeer(id: string, addr: string): Promise<boolean>
  retryNow(ids: string[]): Promise<void>
  /** Kumulierte Länderzählung (Verbindungen nach Land) zurücksetzen */
  resetCountryStats(): Promise<void>
}

export type InvokeChannel = keyof InvokeApi

export interface PreloadApi extends InvokeApi {
  on<K extends MainEventName>(event: K, cb: (payload: MainEvents[K]) => void): () => void
  getPathForFile(file: File): string
  platform: string
}
