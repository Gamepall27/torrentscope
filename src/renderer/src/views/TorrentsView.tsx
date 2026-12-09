import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { useShallow } from 'zustand/react/shallow'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpToLine,
  Copy,
  FileUp,
  FolderInput,
  FolderOpen,
  Inbox,
  Link2,
  ListOrdered,
  Magnet,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Tag,
  Trash2
} from 'lucide-react'
import type { TorrentSnapshot } from '@shared/types'
import { useApp, type Filter } from '@/store/app'
import { bytes, dateTime, eta, num, pct, speed } from '@/lib/format'
import { ContextMenu, Empty, Modal, ProgressBar, StatusBadge, type MenuItem } from '@/components/ui'
import { DetailsPanel } from './details/DetailsPanel'
import { loadPref, savePref } from '@/lib/prefs'

type SortKey = 'queuePos' | 'name' | 'length' | 'progress' | 'status' | 'downloadSpeed' | 'uploadSpeed' | 'eta' | 'numPeers' | 'ratio' | 'category' | 'addedAt'

export function matchesFilter(t: TorrentSnapshot, f: Filter): boolean {
  switch (f) {
    case 'all':
      return true
    case 'active':
      return t.downloadSpeed > 0 || t.uploadSpeed > 0
    case 'downloading':
      return ['downloading', 'stalled', 'metadata', 'checking', 'retrying'].includes(t.status)
    case 'seeding':
      return t.status === 'seeding'
    case 'done':
      return !!t.completedAt
    case 'paused':
      return t.status === 'paused' || t.status === 'done'
    case 'queued':
      return t.status === 'queued'
    case 'error':
      return t.status === 'error' || t.status === 'retrying' || !!t.autoPaused
    default:
      return t.category === f.slice(4)
  }
}

const COLS: { key: SortKey; label: string; width: string; right?: boolean }[] = [
  { key: 'queuePos', label: '#', width: '40px', right: true },
  { key: 'name', label: 'Name', width: 'minmax(200px,3fr)' },
  { key: 'length', label: 'Größe', width: '90px', right: true },
  { key: 'progress', label: 'Fortschritt', width: '150px' },
  { key: 'status', label: 'Status', width: '120px' },
  { key: 'downloadSpeed', label: '↓ Download', width: '90px', right: true },
  { key: 'uploadSpeed', label: '↑ Upload', width: '90px', right: true },
  { key: 'eta', label: 'Restzeit', width: '90px', right: true },
  { key: 'numPeers', label: 'Seeds/Peers', width: '90px', right: true },
  { key: 'ratio', label: 'Ratio', width: '60px', right: true },
  { key: 'category', label: 'Kategorie', width: '90px' },
  { key: 'addedAt', label: 'Hinzugefügt', width: '120px' }
]
const GRID = COLS.map((c) => c.width).join(' ')

export function TorrentsView() {
  // Nur die benötigten Felder abonnieren – sonst rendert die Liste bei jedem Log-Batch neu
  const { torrents, filter, search, selected, focused, select } = useApp(
    useShallow((s) => ({ torrents: s.torrents, filter: s.filter, search: s.search, selected: s.selected, focused: s.focused, select: s.select }))
  )
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>(() =>
    loadPref('sort', { key: 'queuePos' as SortKey, dir: 1 as 1 | -1 }, (v) => {
      const x = v as { key?: string; dir?: number } | null
      return !!x && COLS.some((c) => c.key === x.key) && (x.dir === 1 || x.dir === -1)
    })
  )
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const [confirmRemove, setConfirmRemove] = useState<string[] | null>(null)
  const [categoryFor, setCategoryFor] = useState<string[] | null>(null)
  const [split, setSplit] = useState(() => loadPref('split', 0.5, (v) => typeof v === 'number' && v >= 0.2 && v <= 0.85))
  useEffect(() => savePref('sort', sort), [sort])
  useEffect(() => savePref('split', split), [split])
  const container = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)

  const list = useMemo(() => {
    const q = search.toLowerCase()
    const out = torrents.filter((t) => matchesFilter(t, filter) && (!q || t.name.toLowerCase().includes(q) || t.tags.some((g) => g.toLowerCase().includes(q))))
    out.sort((a, b) => {
      const av = a[sort.key] as unknown
      const bv = b[sort.key] as unknown
      if (typeof av === 'string' && typeof bv === 'string') return av.localeCompare(bv, 'de') * sort.dir
      return ((Number(av) || 0) - (Number(bv) || 0)) * sort.dir
    })
    return out
  }, [torrents, filter, search, sort])

  const ordered = useMemo(() => list.map((t) => t.infoHash), [list])
  const selectedSet = useMemo(() => new Set(selected), [selected])
  // Nur sichtbare Zeilen rendern (Zeilenhöhe h-9 = 36 px)
  const virt = useVirtualizer({ count: list.length, getScrollElement: () => scroller.current, estimateSize: () => 36, overscan: 10 })
  const focusedTorrent = torrents.find((t) => t.infoHash === focused)
  const sel = selected.length ? selected : focused ? [focused] : []

  const actions = useCallback(
    (key: string) => {
      const api = window.api
      switch (key) {
        case 'resume':
          return api.resume(sel)
        case 'pause':
          return api.pause(sel)
        case 'remove':
          return setConfirmRemove(sel)
        case 'recheck':
          return api.recheck(sel)
      }
    },
    [sel]
  )

  // Tastenkürzel
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).tagName === 'INPUT' || (e.target as HTMLElement).tagName === 'TEXTAREA' || (e.target as HTMLElement).tagName === 'SELECT') return
      if (e.key === 'Delete' && sel.length) setConfirmRemove(sel)
      else if (e.key === 'a' && e.ctrlKey) {
        e.preventDefault()
        useApp.setState({ selected: ordered })
      } else if (e.key === ' ' && sel.length) {
        e.preventDefault()
        const anyRunning = torrents.some((t) => sel.includes(t.infoHash) && !['paused', 'done'].includes(t.status))
        void (anyRunning ? window.api.pause(sel) : window.api.resume(sel))
      } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && ordered.length) {
        e.preventDefault()
        const i = ordered.indexOf(focused ?? '')
        const n = e.key === 'ArrowDown' ? Math.min(ordered.length - 1, i + 1) : Math.max(0, i - 1)
        select(ordered[n], e.shiftKey ? 'range' : 'single', ordered)
        virt.scrollToIndex(n, { align: 'auto' })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [sel, ordered, focused, torrents, select, virt])

  const menuItems: MenuItem[] = (() => {
    const first = torrents.find((t) => t.infoHash === sel[0])
    return [
      { label: 'Fortsetzen', icon: <Play size={14} />, onClick: () => actions('resume') },
      { label: 'Pausieren', icon: <Pause size={14} />, onClick: () => actions('pause') },
      { separator: true },
      { label: 'Ordner öffnen', icon: <FolderOpen size={14} />, onClick: () => first && window.api.openPath(first.path) },
      {
        label: 'Speicherort verschieben …',
        icon: <FolderInput size={14} />,
        onClick: async () => {
          const d = await window.api.chooseDirectory(first?.path)
          if (d) await window.api.move(sel, d)
        }
      },
      { label: 'Kategorie setzen …', icon: <Tag size={14} />, onClick: () => setCategoryFor(sel) },
      { label: 'Daten neu prüfen', icon: <RefreshCw size={14} />, onClick: () => actions('recheck') },
      { separator: true },
      {
        label: 'Magnet-Link kopieren',
        icon: <Copy size={14} />,
        onClick: () => window.api.copyText(torrents.filter((t) => sel.includes(t.infoHash)).map((t) => t.magnetURI).join('\n'))
      },
      { label: 'Info-Hash kopieren', icon: <Copy size={14} />, onClick: () => window.api.copyText(sel.join('\n')) },
      { separator: true },
      { label: 'Warteschlange: ganz nach oben', icon: <ArrowUpToLine size={14} />, onClick: () => sel[0] && window.api.queueMove(sel[0], 'top') },
      { label: 'Warteschlange: nach oben', icon: <ArrowUp size={14} />, onClick: () => sel[0] && window.api.queueMove(sel[0], 'up') },
      { label: 'Warteschlange: nach unten', icon: <ArrowDown size={14} />, onClick: () => sel[0] && window.api.queueMove(sel[0], 'down') },
      { label: 'Warteschlange: ganz nach unten', icon: <ArrowDownToLine size={14} />, onClick: () => sel[0] && window.api.queueMove(sel[0], 'bottom') },
      { separator: true },
      { label: 'Entfernen …', icon: <Trash2 size={14} />, danger: true, onClick: () => actions('remove') }
    ]
  })()

  // Trennlinie zwischen Liste und Details verschieben
  const startDrag = (e: React.MouseEvent) => {
    e.preventDefault()
    const rect = container.current!.getBoundingClientRect()
    const move = (ev: MouseEvent) => setSplit(Math.min(0.85, Math.max(0.2, (ev.clientY - rect.top) / rect.height)))
    const up = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <Toolbar sel={sel} onAction={actions} />
      <div ref={container} className="flex min-h-0 flex-1 flex-col">
        <div ref={scroller} className="min-h-0 overflow-auto" style={{ flex: focusedTorrent ? `0 0 ${split * 100}%` : '1 1 auto' }}>
          <div className="sticky top-0 z-10 grid gap-3 border-b border-white/10 bg-page px-3 py-1.5 text-[11px] font-medium text-muted" style={{ gridTemplateColumns: GRID }}>
            {COLS.map((c) => (
              <button
                key={c.key}
                className={`truncate ${c.right ? 'text-right' : 'text-left'} hover:text-ink ${sort.key === c.key ? 'text-ink' : ''}`}
                onClick={() => setSort((s) => ({ key: c.key, dir: s.key === c.key ? ((-s.dir) as 1 | -1) : c.key === 'name' || c.key === 'queuePos' ? 1 : -1 }))}
              >
                {c.label}
                {sort.key === c.key ? (sort.dir === 1 ? ' ▴' : ' ▾') : ''}
              </button>
            ))}
          </div>
          {list.length === 0 ? (
            <Empty icon={<Inbox size={36} />} title={torrents.length ? 'Keine Torrents in dieser Ansicht' : 'Noch keine Torrents'}>
              {torrents.length ? 'Filter oder Suche anpassen.' : 'Füge einen Magnet-Link oder eine .torrent-Datei hinzu – oder ziehe sie einfach ins Fenster.'}
            </Empty>
          ) : (
            <div className="relative" style={{ height: virt.getTotalSize() }}>
              {virt.getVirtualItems().map((v) => {
                const t = list[v.index]
                return (
                  <div key={t.infoHash} className="absolute inset-x-0 top-0" style={{ transform: `translateY(${v.start}px)` }}>
                    <TorrentRow
                      t={t}
                      selected={selectedSet.has(t.infoHash)}
                      onClick={(e) => select(t.infoHash, e.shiftKey ? 'range' : e.ctrlKey || e.metaKey ? 'toggle' : 'single', ordered)}
                      onDoubleClick={() => window.api.openPath(t.path)}
                      onContextMenu={(e) => {
                        e.preventDefault()
                        if (!selectedSet.has(t.infoHash)) select(t.infoHash, 'single', ordered)
                        setMenu({ x: e.clientX, y: e.clientY })
                      }}
                    />
                  </div>
                )
              })}
            </div>
          )}
        </div>
        {focusedTorrent && (
          <>
            <div onMouseDown={startDrag} className="h-1.5 shrink-0 cursor-row-resize border-y border-white/10 bg-page hover:bg-accent/40" />
            <div className="min-h-0 flex-1">
              <ErrorBoundary area="Details" resetKey={focusedTorrent.infoHash} compact>
                <DetailsPanel torrent={focusedTorrent} />
              </ErrorBoundary>
            </div>
          </>
        )}
      </div>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems} onClose={() => setMenu(null)} />}
      {confirmRemove && <RemoveDialog ids={confirmRemove} onClose={() => setConfirmRemove(null)} />}
      {categoryFor && <CategoryDialog ids={categoryFor} onClose={() => setCategoryFor(null)} />}
    </div>
  )
}

function TorrentRow({
  t,
  selected,
  onClick,
  onDoubleClick,
  onContextMenu
}: {
  t: TorrentSnapshot
  selected: boolean
  onClick: (e: React.MouseEvent) => void
  onDoubleClick: () => void
  onContextMenu: (e: React.MouseEvent) => void
}) {
  const color = t.progress >= 1 ? '#0aac23' : t.status === 'paused' || t.status === 'queued' ? '#6b6b6b' : t.status === 'error' ? '#dc3c3d' : '#338ced'
  return (
    <div
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
      className={`tnum grid h-9 cursor-default items-center gap-3 border-b border-white/[0.04] px-3 text-[13px] ${selected ? 'bg-accent/20' : 'hover:bg-white/[0.04]'}`}
      style={{ gridTemplateColumns: GRID }}
    >
      <span className="text-right text-muted">{t.queuePos}</span>
      <div className="flex min-w-0 items-center gap-2">
        <span className="truncate" title={t.name}>
          {t.name}
        </span>
        {t.sequential && <span className="chip">seq</span>}
        {t.tags.slice(0, 3).map((g) => (
          <span key={g} className="chip">
            {g}
          </span>
        ))}
      </div>
      <span className="text-right text-muted">{t.wanted ? bytes(t.wanted) : '–'}</span>
      <div className="flex items-center gap-2">
        <ProgressBar value={t.progress} color={color} />
        <span className="w-12 shrink-0 text-right text-xs">{pct(t.progress, t.progress >= 1 ? 0 : 1)}</span>
      </div>
      <span className="truncate text-xs" title={t.statusText ?? t.error}>
        <StatusBadge status={t.status} text={t.statusText ?? t.error} />
      </span>
      <span className="text-right">{speed(t.downloadSpeed)}</span>
      <span className="text-right">{speed(t.uploadSpeed)}</span>
      <span className="text-right text-muted">{['downloading', 'stalled'].includes(t.status) ? eta(t.eta) : '–'}</span>
      <span className="text-right text-muted">
        {t.numSeeds}/{t.numPeers}
      </span>
      <span className="text-right text-muted">{num(t.ratio, 2)}</span>
      <span className="truncate text-muted">{t.category || '–'}</span>
      <span className="truncate text-xs text-muted">{dateTime(t.addedAt)}</span>
    </div>
  )
}

function Toolbar({ sel, onAction }: { sel: string[]; onAction: (k: string) => void }) {
  const search = useApp((s) => s.search)
  const openAdd = (mode: 'magnet' | 'url') => useApp.setState({ addDialog: { open: true, mode } })
  const addFiles = async () => {
    const files = await window.api.chooseTorrentFiles()
    if (files.length) useApp.setState({ addDialog: { open: true, source: { type: 'file', value: files[0] } } })
    for (const f of files.slice(1)) {
      // weitere Dateien direkt mit Standard-Speicherort hinzufügen
      const settings = useApp.getState().settings!
      await window.api.add({ source: { type: 'file', value: f }, savePath: settings.downloadDir }).catch(() => undefined)
    }
  }
  return (
    <div className="flex items-center gap-1.5 border-b border-white/10 px-3 py-2">
      <button className="btn-primary" onClick={() => openAdd('magnet')}>
        <Plus size={14} /> Hinzufügen
      </button>
      <button className="btn" onClick={() => openAdd('magnet')} title="Magnet-Link hinzufügen">
        <Magnet size={14} />
      </button>
      <button className="btn" onClick={addFiles} title=".torrent-Datei öffnen">
        <FileUp size={14} />
      </button>
      <button className="btn" onClick={() => openAdd('url')} title="Von URL laden">
        <Link2 size={14} />
      </button>
      <div className="mx-1 h-5 w-px bg-white/10" />
      <button className="btn" disabled={!sel.length} onClick={() => onAction('resume')} title="Fortsetzen (Leertaste)">
        <Play size={14} /> Start
      </button>
      <button className="btn" disabled={!sel.length} onClick={() => onAction('pause')} title="Pausieren (Leertaste)">
        <Pause size={14} /> Pause
      </button>
      <button className="btn" disabled={!sel.length} onClick={() => onAction('recheck')} title="Daten neu prüfen">
        <RefreshCw size={14} />
      </button>
      <button className="btn" disabled={!sel.length} onClick={() => sel[0] && window.api.queueMove(sel[0], 'up')} title="In der Warteschlange nach oben">
        <ListOrdered size={14} />
      </button>
      <button className="btn" disabled={!sel.length} onClick={() => onAction('remove')} title="Entfernen (Entf)">
        <Trash2 size={14} />
      </button>
      <div className="relative ml-auto">
        <Search size={14} className="absolute top-1/2 left-2 -translate-y-1/2 text-muted" />
        <input id="torrent-search" className="input w-72 pl-7" placeholder="Name oder Tag suchen … (Strg+F)" value={search} onChange={(e) => useApp.setState({ search: e.target.value })} />
      </div>
    </div>
  )
}

export function RemoveDialog({ ids, onClose }: { ids: string[]; onClose: () => void }) {
  const [withFiles, setWithFiles] = useState(false)
  // Nicht im Selektor filtern: Ein neues Array bei jedem Aufruf löst in zustand 5 eine
  // Endlosschleife aus (React-Fehler #185), der Dialog stürzt ab und nichts wird entfernt.
  const all = useApp((s) => s.torrents)
  const torrents = useMemo(() => all.filter((t) => ids.includes(t.infoHash)), [all, ids])
  return (
    <Modal
      title={ids.length === 1 ? 'Torrent entfernen' : `${ids.length} Torrents entfernen`}
      onClose={onClose}
      width={520}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Abbrechen
          </button>
          <button
            className="btn-primary !bg-critical hover:!bg-[#eb6263]"
            onClick={async () => {
              await window.api.remove(ids, withFiles)
              onClose()
            }}
          >
            Entfernen
          </button>
        </>
      }
    >
      <ul className="mb-3 max-h-40 list-inside list-disc overflow-auto text-[13px]">
        {torrents.map((t) => (
          <li key={t.infoHash} className="truncate">
            {t.name}
          </li>
        ))}
      </ul>
      <label className="flex items-start gap-2 text-[13px]">
        <input type="checkbox" className="mt-0.5 accent-[#dc3c3d]" checked={withFiles} onChange={(e) => setWithFiles(e.target.checked)} />
        <span>
          Heruntergeladene Dateien ebenfalls löschen
          <span className="block text-xs text-muted">Die Dateien werden in den Papierkorb verschoben und lassen sich von dort wiederherstellen.</span>
        </span>
      </label>
    </Modal>
  )
}

function CategoryDialog({ ids, onClose }: { ids: string[]; onClose: () => void }) {
  const settings = useApp((s) => s.settings)
  const [value, setValue] = useState('')
  return (
    <Modal
      title="Kategorie setzen"
      onClose={onClose}
      width={420}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Abbrechen
          </button>
          <button
            className="btn-primary"
            onClick={async () => {
              await window.api.setCategory(ids, value.trim())
              onClose()
            }}
          >
            Übernehmen
          </button>
        </>
      }
    >
      <input className="input" autoFocus list="cat-list" value={value} onChange={(e) => setValue(e.target.value)} placeholder="Kategorie (leer = keine)" />
      <datalist id="cat-list">
        {settings?.categories.map((c) => <option key={c} value={c} />)}
      </datalist>
      <div className="mt-3 flex flex-wrap gap-1.5">
        {settings?.categories.map((c) => (
          <button key={c} className="chip hover:text-ink" onClick={() => setValue(c)}>
            {c}
          </button>
        ))}
      </div>
    </Modal>
  )
}

