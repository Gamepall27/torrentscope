import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { ArrowDownToLine, Download, Eraser, FolderOpen, Pause, Play, Search, X } from 'lucide-react'
import type { DiskReason, LogCategory, LogEntry, LogLevel } from '@shared/types'
import { logStore, useApp } from '@/store/app'
import { bytes, clock, num } from '@/lib/format'
import { IncrementalLogFilter } from '@/lib/logFilter'

const CATS: { id: LogCategory; label: string }[] = [
  { id: 'disk', label: 'Disk-I/O' },
  { id: 'wire', label: 'Protokoll' },
  { id: 'net', label: 'Netzwerk' },
  { id: 'torrent', label: 'Torrent' },
  { id: 'app', label: 'App' }
]
const LEVELS: LogLevel[] = ['debug', 'info', 'warn', 'error']
const LEVEL_LABEL: Record<LogLevel, string> = { debug: 'Debug', info: 'Info', warn: 'Warnung', error: 'Fehler' }
const LEVEL_COLOR: Record<LogLevel, string> = { debug: '#9c9c9c', info: '#efefef', warn: '#fbb315', error: '#dc3c3d' }
const REASONS: { id: DiskReason; label: string }[] = [
  { id: 'download', label: 'Download' },
  { id: 'upload', label: 'Upload' },
  { id: 'verify', label: 'Hash-Prüfung' },
  { id: 'stream', label: 'Stream' },
  { id: 'other', label: 'Import' }
]
const CAT_LABEL: Record<LogCategory, string> = { disk: 'Disk', wire: 'Wire', net: 'Netz', torrent: 'Torrent', app: 'App' }

export function LogTable({ ih, cats: fixedCats, showTorrent = !ih }: { ih?: string; cats?: LogCategory[]; showTorrent?: boolean }) {
  const version = useApp((s) => s.logVersion)
  const paused = useApp((s) => s.logsPaused)
  const torrents = useApp((s) => s.torrents)
  const [cats, setCats] = useState<Set<LogCategory>>(new Set(fixedCats ?? CATS.map((c) => c.id)))
  const [minLevel, setMinLevel] = useState<LogLevel>('debug')
  const [text, setText] = useState('')
  const [op, setOp] = useState<'all' | 'read' | 'write'>('all')
  const [reasons, setReasons] = useState<Set<DiskReason>>(new Set(REASONS.map((r) => r.id)))
  const [wireType, setWireType] = useState('')
  const [torrentFilter, setTorrentFilter] = useState(ih ?? '')
  const [follow, setFollow] = useState(true)
  const [selected, setSelected] = useState<LogEntry | null>(null)
  const query = useDeferredValue(text.toLowerCase())
  const parentRef = useRef<HTMLDivElement>(null)

  const names = useMemo(() => Object.fromEntries(torrents.map((t) => [t.infoHash, t.name])), [torrents])
  const onlyDisk = fixedCats?.length === 1 && fixedCats[0] === 'disk'
  const onlyWire = fixedCats?.length === 1 && fixedCats[0] === 'wire'

  // Inkrementell: pro Batch werden nur die neuen Einträge geprüft, nicht der ganze Puffer
  const inc = useRef(new IncrementalLogFilter())
  const rows = useMemo(() => {
    return inc.current.update(logStore.entries, { cats, minLevel, ih: ih ?? torrentFilter, op, reasons, wireType, query })
    // logVersion steuert die Aktualisierung des (nicht-reaktiven) Puffers
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, cats, minLevel, query, op, reasons, wireType, torrentFilter, ih])

  const virt = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 22,
    overscan: 30
  })

  useEffect(() => {
    if (follow && rows.length) virt.scrollToIndex(rows.length - 1, { align: 'end' })
  }, [rows.length, follow, virt])

  // Durchsatz-Kennzahlen der gefilterten Disk-Einträge
  const diskStats = useMemo(() => {
    if (!onlyDisk) return null
    let r = 0
    let w = 0
    let rb = 0
    let wb = 0
    let ms = 0
    for (const e of rows) {
      if (!e.disk) continue
      ms += e.disk.ms
      if (e.disk.op === 'read') {
        r++
        rb += e.disk.length
      } else {
        w++
        wb += e.disk.length
      }
    }
    return { r, w, rb, wb, avg: rows.length ? ms / rows.length : 0 }
  }, [rows, onlyDisk])

  const exportLogs = async (format: 'ndjson' | 'csv') => {
    const path = await window.api.exportLogs(format, {
      cats: [...cats],
      minLevel,
      ih: ih ?? (torrentFilter || undefined),
      text: text || undefined
    })
    if (path) useApp.getState().toast({ kind: 'success', text: `Exportiert: ${path}` })
  }

  const toggle = <T,>(set: Set<T>, v: T, setter: (s: Set<T>) => void) => {
    const n = new Set(set)
    if (n.has(v)) n.delete(v)
    else n.add(v)
    setter(n)
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Filterzeile */}
      <div className="flex flex-wrap items-center gap-2 border-b border-white/10 px-3 py-2">
        <div className="relative">
          <Search size={14} className="absolute top-1/2 left-2 -translate-y-1/2 text-muted" />
          <input className="input w-56 pl-7" placeholder="Suchen (Text, Peer, Datei) …" value={text} onChange={(e) => setText(e.target.value)} />
        </div>
        {!fixedCats && (
          <div className="flex gap-1">
            {CATS.map((c) => (
              <button
                key={c.id}
                onClick={() => toggle(cats, c.id, setCats)}
                className={`rounded-md border px-2 py-1 text-xs ${cats.has(c.id) ? 'border-accent/60 bg-accent/15 text-ink' : 'border-white/10 text-muted'}`}
              >
                {c.label}
              </button>
            ))}
          </div>
        )}
        {onlyDisk && (
          <>
            <select className="input w-auto" value={op} onChange={(e) => setOp(e.target.value as typeof op)}>
              <option value="all">Lesen + Schreiben</option>
              <option value="read">nur Lesen</option>
              <option value="write">nur Schreiben</option>
            </select>
            <div className="flex gap-1">
              {REASONS.map((r) => (
                <button
                  key={r.id}
                  onClick={() => toggle(reasons, r.id, setReasons)}
                  className={`rounded-md border px-2 py-1 text-xs ${reasons.has(r.id) ? 'border-accent/60 bg-accent/15 text-ink' : 'border-white/10 text-muted'}`}
                >
                  {r.label}
                </button>
              ))}
            </div>
          </>
        )}
        {onlyWire && (
          <select className="input w-auto" value={wireType} onChange={(e) => setWireType(e.target.value)}>
            <option value="">Alle Nachrichten</option>
            {['handshake', 'bitfield', 'have', 'request', 'piece', 'cancel', 'choke', 'unchoke', 'interested', 'uninterested', 'extended', 'port', 'reject'].map(
              (t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              )
            )}
          </select>
        )}
        {!fixedCats && (
          <select className="input w-auto" value={minLevel} onChange={(e) => setMinLevel(e.target.value as LogLevel)}>
            {LEVELS.map((l) => (
              <option key={l} value={l}>
                ab {LEVEL_LABEL[l]}
              </option>
            ))}
          </select>
        )}
        {!ih && (
          <select className="input w-56" value={torrentFilter} onChange={(e) => setTorrentFilter(e.target.value)}>
            <option value="">Alle Torrents</option>
            {torrents.map((t) => (
              <option key={t.infoHash} value={t.infoHash}>
                {t.name}
              </option>
            ))}
          </select>
        )}
        <div className="ml-auto flex items-center gap-1">
          <span className="tnum mr-2 text-xs text-muted">{num(rows.length)} Einträge</span>
          <button
            className={`btn-ghost ${follow ? 'text-ink' : ''}`}
            title="Automatisch mitscrollen"
            onClick={() => setFollow(!follow)}
          >
            <ArrowDownToLine size={14} /> {follow ? 'Folgt' : 'Folgen'}
          </button>
          <button className="btn-ghost" title={paused ? 'Live-Ansicht fortsetzen' : 'Ansicht einfrieren (Aufzeichnung läuft weiter)'} onClick={() => useApp.setState({ logsPaused: !paused, logVersion: version + 1 })}>
            {paused ? <Play size={14} /> : <Pause size={14} />}
            {paused ? 'Fortsetzen' : 'Einfrieren'}
          </button>
          <button className="btn-ghost" onClick={() => exportLogs('csv')} title="Als CSV exportieren">
            <Download size={14} /> CSV
          </button>
          <button className="btn-ghost" onClick={() => exportLogs('ndjson')} title="Als NDJSON exportieren">
            <Download size={14} /> NDJSON
          </button>
          {!ih && (
            <>
              <button className="btn-ghost" onClick={() => window.api.openLogFolder()} title="Ordner mit Logdateien öffnen">
                <FolderOpen size={14} />
              </button>
              <button
                className="btn-ghost"
                title="Puffer leeren"
                onClick={async () => {
                  await window.api.clearLogs()
                  logStore.entries = []
                  useApp.setState({ logVersion: version + 1 })
                }}
              >
                <Eraser size={14} />
              </button>
            </>
          )}
        </div>
      </div>

      {diskStats && (
        <div className="tnum flex gap-5 border-b border-white/10 px-3 py-1.5 text-xs text-muted">
          <span>
            <Dot color="#00a888" /> {num(diskStats.r)} Lesevorgänge · {bytes(diskStats.rb)}
          </span>
          <span>
            <Dot color="#d28e05" /> {num(diskStats.w)} Schreibvorgänge · {bytes(diskStats.wb)}
          </span>
          <span>Ø {diskStats.avg.toFixed(2)} ms pro Operation</span>
        </div>
      )}

      {/* Kopfzeile */}
      <div className="grid shrink-0 gap-2 border-b border-white/10 bg-surface px-3 py-1 text-[11px] font-medium text-muted" style={{ gridTemplateColumns: cols(showTorrent, onlyDisk) }}>
        <span>Zeit</span>
        <span>{onlyDisk ? 'Vorgang' : 'Kategorie'}</span>
        {onlyDisk ? (
          <>
            <span className="text-right">Piece</span>
            <span className="text-right">Offset</span>
            <span className="text-right">Länge</span>
            <span className="text-right">Dauer</span>
            <span>Grund</span>
            <span>Datei(en)</span>
          </>
        ) : (
          <>
            <span>Stufe</span>
            {showTorrent && <span>Torrent</span>}
            <span>Nachricht</span>
          </>
        )}
      </div>

      <div className="flex min-h-0 flex-1">
        <div
          ref={parentRef}
          className="min-h-0 flex-1 overflow-auto font-mono text-[12px]"
          onWheel={(e) => e.deltaY < 0 && follow && setFollow(false)}
        >
          <div style={{ height: virt.getTotalSize(), position: 'relative' }}>
            {virt.getVirtualItems().map((vi) => {
              const e = rows[vi.index]
              return (
                <div
                  key={e.id}
                  onClick={() => setSelected(e)}
                  className={`tnum absolute inset-x-0 grid cursor-default items-center gap-2 px-3 whitespace-nowrap ${
                    selected?.id === e.id ? 'bg-accent/20' : vi.index % 2 ? 'bg-white/[0.015]' : ''
                  } hover:bg-white/5`}
                  style={{ top: vi.start, height: 22, gridTemplateColumns: cols(showTorrent, onlyDisk) }}
                >
                  <span className="text-muted">{clock(e.t)}</span>
                  {onlyDisk && e.disk ? (
                    <>
                      <span>
                        <Dot color={e.disk.op === 'read' ? '#00a888' : '#d28e05'} /> {e.disk.op === 'read' ? 'LESEN' : 'SCHREIBEN'}
                      </span>
                      <span className="text-right">{e.disk.piece}</span>
                      <span className="text-right text-muted">{num(e.disk.offset)}</span>
                      <span className="text-right">{bytes(e.disk.length)}</span>
                      <span className="text-right text-muted">{e.disk.ms.toFixed(2)} ms</span>
                      <span className={e.disk.error ? 'text-[#eb6263]' : 'text-muted'}>
                        {e.disk.error ? 'FEHLER' : REASONS.find((r) => r.id === e.disk!.reason)?.label}
                        {e.disk.peer ? ` → ${e.disk.peer}` : ''}
                      </span>
                      <span className="truncate" title={e.disk.files.map((f) => `${f.path} @${f.offset} (${f.length} B)`).join('\n')}>
                        {e.disk.files.map((f) => `${f.path} @${num(f.offset)}`).join(' | ')}
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="text-muted">{CAT_LABEL[e.cat]}</span>
                      <span style={{ color: LEVEL_COLOR[e.level] }}>{LEVEL_LABEL[e.level]}</span>
                      {showTorrent && <span className="truncate text-muted">{e.ih ? (names[e.ih] ?? e.ih.slice(0, 8)) : ''}</span>}
                      <span className="truncate">
                        {e.wire && <span className="mr-2 text-muted">{e.wire.peer}</span>}
                        {e.msg}
                      </span>
                    </>
                  )}
                </div>
              )
            })}
          </div>
        </div>
        {selected && (
          <div className="flex w-96 shrink-0 flex-col border-l border-white/10 bg-surface">
            <div className="flex items-center justify-between border-b border-white/10 px-3 py-2 text-xs font-medium">
              Eintrag #{selected.id}
              <button className="btn-ghost" onClick={() => setSelected(null)}>
                <X size={14} />
              </button>
            </div>
            <pre className="min-h-0 flex-1 overflow-auto p-3 font-mono text-[11px] whitespace-pre-wrap text-muted select-text">
              {JSON.stringify({ ...selected, zeit: new Date(selected.t).toISOString() }, null, 2)}
            </pre>
          </div>
        )}
      </div>
    </div>
  )
}

function cols(showTorrent: boolean, disk: boolean): string {
  if (disk) return '128px 100px 64px 80px 84px 76px 170px minmax(0,1fr)'
  return showTorrent ? '128px 64px 64px 180px minmax(0,1fr)' : '128px 64px 64px minmax(0,1fr)'
}

function Dot({ color }: { color: string }) {
  return <span className="inline-block h-2 w-2 rounded-full align-middle" style={{ background: color }} />
}
