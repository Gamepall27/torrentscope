import { useEffect, useMemo, useState } from 'react'
import { Copy, ExternalLink, Eye, FolderOpen, Search } from 'lucide-react'
import type { DetailPart, TorrentDetail, TorrentSnapshot } from '@shared/types'
import { loadTorrentHistory, useApp } from '@/store/app'
import { loadPref, savePref } from '@/lib/prefs'
import { ProblemBanner } from './ProblemBanner'
import { axisSpeed, bytes, countryFlag, countryName, dateTime, eta, num, pct, speed } from '@/lib/format'
import { FileTree } from '@/components/FileTree'
import { LogTable } from '@/components/LogTable'
import { PieceMap } from '@/components/PieceMap'
import { RangePicker, TimeChart, type RangeSec } from '@/components/TimeChart'
import { Empty, ProgressBar, StatusBadge, Tabs } from '@/components/ui'

type Tab = 'overview' | 'graphs' | 'files' | 'pieces' | 'peers' | 'trackers' | 'disk' | 'wire' | 'events'

/** Welche Detail-Teile ein Tab vom Main-Prozess braucht (undefined = keine Abfrage) */
const TAB_PARTS: Partial<Record<Tab, DetailPart[]>> = {
  overview: [],
  files: ['files'],
  pieces: ['pieces'],
  peers: ['peers'],
  trackers: ['trackers']
}

const TABS: { id: Tab; label: string }[] = [
  { id: 'overview', label: 'Übersicht' },
  { id: 'graphs', label: 'Graphen' },
  { id: 'files', label: 'Dateien' },
  { id: 'pieces', label: 'Pieces' },
  { id: 'peers', label: 'Peers' },
  { id: 'trackers', label: 'Tracker' },
  { id: 'disk', label: 'Disk-I/O' },
  { id: 'wire', label: 'Protokoll' },
  { id: 'events', label: 'Ereignisse' }
]

export function DetailsPanel({ torrent }: { torrent: TorrentSnapshot }) {
  const [tab, setTabState] = useState<Tab>(() => loadPref<Tab>('detailTab', 'overview', (v) => TABS.some((t) => t.id === v)))
  const setTab = (t: Tab) => {
    setTabState(t)
    savePref('detailTab', t)
  }
  const [detail, setDetail] = useState<TorrentDetail | null>(null)
  const ih = torrent.infoHash

  // Details jede Sekunde nachladen – nur die Teile, die der Tab braucht
  const parts = TAB_PARTS[tab]
  const partsKey = parts?.join(',') ?? ''
  const needsDetail = !!parts
  useEffect(() => {
    setDetail(null)
    void loadTorrentHistory(ih)
  }, [ih])
  useEffect(() => {
    if (!needsDetail) return
    let alive = true
    const load = async () => {
      // Fenster verborgen/minimiert: nicht abfragen
      if (document.hidden) return
      try {
        const d = await window.api.getDetail(ih, partsKey ? (partsKey.split(',') as DetailPart[]) : [])
        if (alive) setDetail(d)
      } catch {
        /* nächster Versuch in 1 s */
      }
    }
    void load()
    const t = setInterval(load, 1000)
    const onVis = () => void load()
    document.addEventListener('visibilitychange', onVis)
    return () => {
      alive = false
      clearInterval(t)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [ih, needsDetail, partsKey])

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <Tabs<Tab>
        tabs={TABS}
        value={tab}
        onChange={setTab}
        right={<div className="max-w-[40%] truncate pr-2 text-xs text-muted" title={torrent.name}>{torrent.name}</div>}
      />
      <div className="min-h-0 flex-1 overflow-auto">
        {tab === 'overview' && <Overview t={torrent} d={detail} />}
        {tab === 'graphs' && <Graphs ih={ih} />}
        {tab === 'files' && <Files t={torrent} d={detail} />}
        {tab === 'pieces' && <Pieces t={torrent} d={detail} />}
        {tab === 'peers' && <Peers d={detail} ih={ih} />}
        {tab === 'trackers' && <Trackers d={detail} />}
        {tab === 'disk' && <LogTable ih={ih} cats={['disk']} />}
        {tab === 'wire' && <LogTable ih={ih} cats={['wire']} />}
        {tab === 'events' && <LogTable ih={ih} cats={['torrent', 'net', 'app']} />}
      </div>
    </div>
  )
}

function Row({ k, v, mono }: { k: string; v: React.ReactNode; mono?: boolean }) {
  return (
    <>
      <div className="text-muted">{k}</div>
      <div className={`min-w-0 truncate ${mono ? 'font-mono text-xs leading-5' : ''}`}>{v}</div>
    </>
  )
}

function Overview({ t, d }: { t: TorrentSnapshot; d: TorrentDetail | null }) {
  return (
    <div className="grid grid-cols-[1fr_1fr_1fr] gap-6 p-4 text-[13px]">
      <ProblemBanner t={t} />
      <div className="col-span-3 flex items-center gap-4">
        <div className="flex-1">
          <ProgressBar value={t.progress} height={8} color={t.progress >= 1 ? '#0aac23' : '#338ced'} />
        </div>
        <span className="tnum text-lg font-semibold">{pct(t.progress)}</span>
        <StatusBadge status={t.status} text={t.statusText} />
        {t.statusText && <span className="text-xs text-muted">{t.statusText}</span>}
      </div>
      <div className="grid grid-cols-[130px_1fr] content-start gap-x-3 gap-y-1.5">
        <div className="col-span-2 mb-1 text-xs font-semibold tracking-wide text-muted uppercase">Übertragung</div>
        <Row k="Heruntergeladen" v={`${bytes(t.downloaded)} von ${bytes(t.wanted)}`} />
        <Row k="Hochgeladen" v={bytes(t.uploaded)} />
        <Row k="Ratio" v={num(t.ratio, 3)} />
        <Row k="Download" v={speed(t.downloadSpeed)} />
        <Row k="Upload" v={speed(t.uploadSpeed)} />
        <Row k="Restzeit" v={eta(t.eta)} />
        <Row k="Peers / Seeds" v={`${t.numPeers} / ${t.numSeeds}`} />
        {d && <Row k="Verteilte Kopien" v={num(d.distributedCopies, 3)} />}
        {d && <Row k="Hash-Fehler" v={d.hashFailures} />}
      </div>
      <div className="grid grid-cols-[130px_1fr] content-start gap-x-3 gap-y-1.5">
        <div className="col-span-2 mb-1 text-xs font-semibold tracking-wide text-muted uppercase">Disk-I/O (diese Sitzung)</div>
        {d ? (
          <>
            <Row k="Gelesen" v={`${bytes(d.diskTotals.bytesRead)} · ${num(d.diskTotals.readOps)} Ops`} />
            <Row k="Geschrieben" v={`${bytes(d.diskTotals.bytesWritten)} · ${num(d.diskTotals.writeOps)} Ops`} />
            <Row k="I/O-Fehler" v={d.diskTotals.errors} />
          </>
        ) : (
          <Row k="" v="…" />
        )}
        <div className="col-span-2 mt-3 mb-1 text-xs font-semibold tracking-wide text-muted uppercase">Zeit</div>
        <Row k="Hinzugefügt" v={dateTime(t.addedAt)} />
        <Row k="Abgeschlossen" v={dateTime(t.completedAt)} />
        {d?.created && <Row k="Erstellt am" v={dateTime(d.created)} />}
      </div>
      <div className="grid grid-cols-[130px_1fr] content-start gap-x-3 gap-y-1.5">
        <div className="col-span-2 mb-1 text-xs font-semibold tracking-wide text-muted uppercase">Info</div>
        <Row k="Gesamtgröße" v={bytes(t.length)} />
        <Row k="Pieces" v={t.numPieces ? `${num(t.numPieces)} à ${bytes(t.pieceLength)}` : '–'} />
        <Row
          k="Speicherort"
          v={
            <button className="inline-flex max-w-full items-center gap-1 truncate text-accent hover:underline" onClick={() => window.api.openPath(t.path)}>
              <FolderOpen size={12} className="shrink-0" />
              <span className="truncate">{t.path}</span>
            </button>
          }
        />
        <Row
          k="Info-Hash"
          mono
          v={
            <button className="inline-flex items-center gap-1 hover:text-accent" onClick={() => window.api.copyText(t.infoHash)} title="Kopieren">
              {t.infoHash} <Copy size={11} />
            </button>
          }
        />
        <Row k="Kategorie" v={t.category || '–'} />
        <Row k="Tags" v={t.tags.length ? t.tags.join(', ') : '–'} />
        {d?.createdBy && <Row k="Erstellt mit" v={d.createdBy} />}
        {d && <Row k="Privat" v={d.private ? 'Ja (kein DHT/PEX)' : 'Nein'} />}
        {d?.comment && <Row k="Kommentar" v={<span title={d.comment}>{d.comment}</span>} />}
      </div>
    </div>
  )
}

function Graphs({ ih }: { ih: string }) {
  const hist = useApp((s) => s.torrentHistory[ih]) ?? []
  const [range, setRange] = useState<RangeSec>(300)
  return (
    <div className="grid grid-cols-2 gap-3 p-3">
      <TimeChart
        title="Geschwindigkeit"
        data={hist}
        range={range}
        format={axisSpeed}
        series={[
          { key: 'down', label: 'Download', color: '#338ced' },
          { key: 'up', label: 'Upload', color: '#e76624' }
        ]}
        right={<RangePicker value={range} onChange={setRange} />}
      />
      <TimeChart
        title="Disk-Durchsatz"
        data={hist}
        range={range}
        format={axisSpeed}
        series={[
          { key: 'diskRead', label: 'Lesen', color: '#00a888' },
          { key: 'diskWrite', label: 'Schreiben', color: '#d28e05' }
        ]}
      />
      <TimeChart title="Verbundene Peers" data={hist} range={range} format={(v) => num(v)} series={[{ key: 'peers', label: 'Peers', color: '#9887ef' }]} />
      <TimeChart
        title="Disk-Operationen pro Sekunde"
        data={hist}
        range={range}
        format={(v) => num(v)}
        series={[
          { key: 'readOps', label: 'Lese-Ops', color: '#00a888' },
          { key: 'writeOps', label: 'Schreib-Ops', color: '#d28e05' }
        ]}
      />
      <TimeChart title="Ø Dauer einer Disk-Operation" data={hist} range={range} format={(v) => `${v.toFixed(1)} ms`} series={[{ key: 'diskMs', label: 'Latenz', color: '#e24d8b' }]} />
    </div>
  )
}

function Files({ t, d }: { t: TorrentSnapshot; d: TorrentDetail | null }) {
  const [filter, setFilter] = useState('')
  if (!d) return <Empty title="Lade Dateien …" />
  if (!d.files.length) return <Empty title="Noch keine Dateiliste">Die Metadaten werden gerade von den Peers geladen.</Empty>
  const openPreview = async (index: number) => {
    const f = d.files[index]
    const url = await window.api.previewUrl(t.infoHash, index)
    useApp.setState({ preview: { ih: t.infoHash, index, name: f.name, mime: f.mime, url, absPath: f.absPath } })
  }
  return (
    <div className="p-3">
      <div className="mb-2 flex items-center gap-2">
        <div className="relative">
          <Search size={14} className="absolute top-1/2 left-2 -translate-y-1/2 text-muted" />
          <input className="input w-64 pl-7" placeholder="Dateien filtern …" value={filter} onChange={(e) => setFilter(e.target.value)} />
        </div>
        <span className="text-xs text-muted">
          {d.files.length} Datei(en) · {bytes(d.files.reduce((a, f) => a + f.length, 0))}
        </span>
        <label className="ml-auto flex items-center gap-2 text-xs text-muted">
          <input type="checkbox" className="accent-[#338ced]" checked={t.sequential} onChange={(e) => window.api.setSequential(t.infoHash, e.target.checked)} />
          Sequenziell laden
        </label>
      </div>
      <FileTree
        filter={filter}
        showProgress
        files={d.files.map((f) => ({ index: f.index, path: f.path, length: f.length, priority: f.priority, progress: f.progress }))}
        onPriority={(idx, p) => window.api.setFilePriorities(t.infoHash, Object.fromEntries(idx.map((i) => [i, p])))}
        actions={(f) => {
          const info = d.files[f.index]
          return (
            <>
              <button className="btn-ghost px-1.5" title="Vorschau / Stream" onClick={() => openPreview(f.index)}>
                <Eye size={14} />
              </button>
              <button className="btn-ghost px-1.5" title="Öffnen" disabled={info.progress < 1} onClick={() => window.api.openPath(info.absPath)}>
                <ExternalLink size={14} />
              </button>
              <button className="btn-ghost px-1.5" title="Im Ordner zeigen" onClick={() => window.api.showInFolder(info.absPath)}>
                <FolderOpen size={14} />
              </button>
            </>
          )
        }}
      />
    </div>
  )
}

function Pieces({ t, d }: { t: TorrentSnapshot; d: TorrentDetail | null }) {
  const [mode, setMode] = useState<'state' | 'availability'>('state')
  if (!d) return <Empty title="Lade Pieces …" />
  if (!d.pieces.length) return <Empty title="Noch keine Piece-Informationen">Die Metadaten fehlen noch.</Empty>
  return (
    <div className="p-4">
      <div className="mb-3 flex items-center gap-3">
        <div className="inline-flex rounded-md border border-white/10 p-0.5">
          {(['state', 'availability'] as const).map((m) => (
            <button key={m} onClick={() => setMode(m)} className={`rounded px-2.5 py-1 text-xs ${mode === m ? 'bg-white/10 text-ink' : 'text-muted hover:text-ink'}`}>
              {m === 'state' ? 'Status' : 'Verfügbarkeit im Schwarm'}
            </button>
          ))}
        </div>
        <span className="text-xs text-muted">
          {num(d.pieces.length)} Pieces à {bytes(t.pieceLength)} · Verteilte Kopien {num(d.distributedCopies, 2)}
        </span>
      </div>
      <PieceMap pieces={d.pieces} availability={d.availability} mode={mode} />
    </div>
  )
}

function AddPeerBar({ ih }: { ih: string }) {
  const [addr, setAddr] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    if (!addr.trim()) return
    setBusy(true)
    try {
      const ok = await window.api.addPeer(ih, addr.trim())
      useApp.getState().toast({ kind: ok ? 'success' : 'warn', text: ok ? `Verbinde mit ${addr.trim()} …` : 'Peer ist bereits bekannt oder gesperrt' })
      if (ok) setAddr('')
    } catch (e) {
      useApp.getState().toast({ kind: 'error', text: (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') })
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      className="flex items-center gap-2 border-b border-white/10 px-3 py-2"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      <input className="input w-64" placeholder="IP:Port, z. B. 192.168.1.20:51413" value={addr} onChange={(e) => setAddr(e.target.value)} />
      <button className="btn" type="submit" disabled={busy || !addr.trim()}>
        Peer hinzufügen
      </button>
      <span className="text-xs text-muted">Direkt verbinden, z. B. mit einem Rechner im eigenen Netz</span>
    </form>
  )
}

function Peers({ d, ih }: { d: TorrentDetail | null; ih: string }) {
  return (
    <>
      <AddPeerBar ih={ih} />
      <PeerTable d={d} />
    </>
  )
}

function PeerTable({ d }: { d: TorrentDetail | null }) {
  const [sort, setSort] = useState<'down' | 'up' | 'progress' | 'client'>('down')
  const peers = useMemo(() => {
    const list = [...(d?.peers ?? [])]
    list.sort((a, b) =>
      sort === 'down' ? b.downloadSpeed - a.downloadSpeed : sort === 'up' ? b.uploadSpeed - a.uploadSpeed : sort === 'progress' ? b.progress - a.progress : a.client.localeCompare(b.client)
    )
    return list
  }, [d, sort])
  if (!d) return <Empty title="Lade Peers …" />
  if (!peers.length) return <Empty title="Keine verbundenen Peers">Peers werden über Tracker, DHT, PEX und LSD gesucht.</Empty>
  const H = ({ id, children, right }: { id?: typeof sort; children: React.ReactNode; right?: boolean }) => (
    <button
      disabled={!id}
      onClick={() => id && setSort(id)}
      className={`${right ? 'text-right' : 'text-left'} ${id && sort === id ? 'text-ink' : ''} disabled:cursor-default`}
    >
      {children}
      {id && sort === id ? ' ▾' : ''}
    </button>
  )
  const cols = '28px minmax(150px,1.3fr) minmax(120px,1fr) 70px 70px 120px 90px 90px 90px 90px'
  return (
    <div className="text-[13px]">
      <div className="sticky top-0 grid gap-3 border-b border-white/10 bg-surface px-3 py-1.5 text-[11px] font-medium text-muted" style={{ gridTemplateColumns: cols }}>
        <span />
        <H>Adresse</H>
        <H id="client">Client</H>
        <H>Typ</H>
        <H>Flags</H>
        <H id="progress">Fortschritt</H>
        <H id="down" right>
          ↓ Rate
        </H>
        <H id="up" right>
          ↑ Rate
        </H>
        <H right>Geladen</H>
        <H right>Gesendet</H>
      </div>
      {peers.map((p) => (
        <div key={p.id} className="tnum grid items-center gap-3 px-3 py-1 hover:bg-white/5" style={{ gridTemplateColumns: cols }}>
          <span className="font-mono text-[11px] text-muted" title={countryName(p.country)}>
            {countryFlag(p.country)}
          </span>
          <span className="truncate font-mono text-xs" title={p.id}>
            {p.id}
          </span>
          <span className="truncate">{p.client}</span>
          <span className="text-xs text-muted">{p.type.replace('Outgoing', ' →').replace('Incoming', ' ←')}</span>
          <span className="font-mono text-xs text-muted" title="D/d = lädt/will laden · U/u = sendet/will senden · i = interessiert, gedrosselt · c = Peer interessiert, wir drosseln · P = uTP · W = WebSeed · I = eingehend">
            {p.flags || '–'}
          </span>
          <div className="flex items-center gap-2">
            <ProgressBar value={p.progress} color={p.progress >= 1 ? '#0aac23' : '#338ced'} height={5} />
            <span className="w-12 shrink-0 text-right text-xs text-muted">{pct(p.progress, 0)}</span>
          </div>
          <span className="text-right">{speed(p.downloadSpeed)}</span>
          <span className="text-right">{speed(p.uploadSpeed)}</span>
          <span className="text-right text-muted">{bytes(p.downloaded)}</span>
          <span className="text-right text-muted">{bytes(p.uploaded)}</span>
        </div>
      ))}
    </div>
  )
}

function Trackers({ d }: { d: TorrentDetail | null }) {
  if (!d) return <Empty title="Lade Tracker …" />
  return (
    <div className="p-3 text-[13px]">
      <div className="grid grid-cols-[minmax(0,1fr)_110px_80px_80px_150px] gap-3 border-b border-white/10 px-2 py-1.5 text-[11px] font-medium text-muted">
        <span>URL</span>
        <span>Status</span>
        <span className="text-right">Seeder</span>
        <span className="text-right">Leecher</span>
        <span>Letztes Announce</span>
      </div>
      {[
        { url: '** DHT **', status: d.dht.enabled ? 'ok' : 'error', message: d.dht.enabled ? `${d.dht.nodes} Knoten in der Routing-Tabelle` : 'deaktiviert' },
        { url: '** PEX **', status: d.private ? 'error' : 'ok', message: d.private ? 'privater Torrent' : 'Peer-Austausch aktiv' }
      ].map((s) => (
        <div key={s.url} className="grid grid-cols-[minmax(0,1fr)_110px_80px_80px_150px] gap-3 px-2 py-1 text-muted">
          <span>{s.url}</span>
          <span>{s.status === 'ok' ? 'Aktiv' : 'Aus'}</span>
          <span className="col-span-3">{s.message}</span>
        </div>
      ))}
      {d.trackers.map((tr) => (
        <div key={tr.url} className="tnum grid grid-cols-[minmax(0,1fr)_110px_80px_80px_150px] items-center gap-3 rounded px-2 py-1 hover:bg-white/5">
          <span className="truncate font-mono text-xs" title={tr.message ?? tr.url}>
            {tr.url}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className="inline-block h-2 w-2 rounded-full"
              style={{ background: tr.status === 'ok' ? '#0aac23' : tr.status === 'error' ? '#dc3c3d' : '#9c9c9c' }}
            />
            {tr.status === 'ok' ? 'Funktioniert' : tr.status === 'error' ? 'Fehler' : 'Ausstehend'}
          </span>
          <span className="text-right">{tr.seeders ?? '–'}</span>
          <span className="text-right">{tr.leechers ?? '–'}</span>
          <span className="text-muted">{tr.lastAnnounce ? dateTime(tr.lastAnnounce) : '–'}</span>
        </div>
      ))}
      {!d.trackers.length && <div className="px-2 py-3 text-muted">Dieser Torrent hat keine Tracker (nur DHT/PEX).</div>}
    </div>
  )
}
