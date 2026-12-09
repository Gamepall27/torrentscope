import { useEffect, useMemo, useState } from 'react'
import {
  Activity,
  AlertCircle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Download,
  FilePlus2,
  Gauge,
  HardDrive,
  Info,
  Layers,
  ListOrdered,
  Network,
  PauseCircle,
  ScrollText,
  Settings as SettingsIcon,
  Sprout,
  Tag,
  TriangleAlert,
  Upload,
  X,
  Zap
} from 'lucide-react'
import { addSource, initApp, useApp, type Filter, type View } from '@/store/app'
import { bytes, num, speed } from '@/lib/format'
import { AddTorrentDialog, FileSelectDialog } from '@/components/AddTorrentDialog'
import { LogTable } from '@/components/LogTable'
import { PreviewModal } from '@/components/PreviewModal'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import { CreateView } from '@/views/CreateView'
import { DashboardView } from '@/views/DashboardView'
import { SettingsView } from '@/views/SettingsView'
import { matchesFilter, TorrentsView } from '@/views/TorrentsView'
import { ShortcutHelp, useGlobalShortcuts } from '@/components/Shortcuts'

/** Stabiler Leerwert für Selektoren (ein neues `[]` je Aufruf ließe zustand endlos neu rendern) */
const NO_CATEGORIES: string[] = []

const VIEW_NAMES: Record<string, string> = {
  torrents: 'Torrents',
  dashboard: 'Dashboard',
  logs: 'Logs',
  create: 'Torrent erstellen',
  settings: 'Einstellungen'
}

export default function App() {
  const ready = useApp((s) => s.ready)
  const view = useApp((s) => s.view)
  const addOpen = useApp((s) => s.addDialog.open)
  const [dragging, setDragging] = useState(false)

  useEffect(() => {
    void initApp()
  }, [])
  useGlobalShortcuts()

  // Drag & Drop von .torrent-Dateien und Magnet-Links
  useEffect(() => {
    let depth = 0
    const enter = (e: DragEvent) => {
      e.preventDefault()
      depth++
      setDragging(true)
    }
    const leave = () => {
      depth = Math.max(0, depth - 1)
      if (!depth) setDragging(false)
    }
    const over = (e: DragEvent) => e.preventDefault()
    const drop = async (e: DragEvent) => {
      e.preventDefault()
      depth = 0
      setDragging(false)
      const files = [...(e.dataTransfer?.files ?? [])].filter((f) => f.name.toLowerCase().endsWith('.torrent'))
      for (const f of files) await addSource({ type: 'file', value: window.api.getPathForFile(f) })
      const text = e.dataTransfer?.getData('text/plain')?.trim()
      if (!files.length && text) {
        if (text.startsWith('magnet:')) await addSource({ type: 'magnet', value: text })
        else if (/^https?:\/\//.test(text)) useApp.setState({ addDialog: { open: true, source: { type: 'url', value: text } } })
      }
    }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragleave', leave)
    window.addEventListener('dragover', over)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('dragover', over)
      window.removeEventListener('drop', drop)
    }
  }, [])

  // Strg+V mit Magnet-Link fügt direkt hinzu
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const el = e.target as HTMLElement
      if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') return
      const text = e.clipboardData?.getData('text/plain')?.trim()
      if (text?.startsWith('magnet:')) void addSource({ type: 'magnet', value: text })
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [])

  if (!ready) {
    return <div className="flex h-full items-center justify-center text-muted">Starte Torrentscope …</div>
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex min-h-0 flex-1">
        <Sidebar />
        <main className="min-w-0 flex-1">
          <ErrorBoundary area={VIEW_NAMES[view] ?? view} resetKey={view}>
            {view === 'torrents' && <TorrentsView />}
            {view === 'dashboard' && <DashboardView />}
            {view === 'logs' && <LogTable />}
            {view === 'create' && <CreateView />}
            {view === 'settings' && <SettingsView />}
          </ErrorBoundary>
        </main>
      </div>
      <StatusBar />
      {addOpen && <AddTorrentDialog />}
      <FileSelectDialog />
      <ErrorBoundary area="Vorschau" compact>
        <PreviewModal />
      </ErrorBoundary>
      <Toasts />
      <ShortcutHelp />
      {dragging && (
        <div className="pointer-events-none fixed inset-3 z-[60] flex items-center justify-center rounded-2xl border-2 border-dashed border-accent bg-accent/10 text-lg font-medium">
          .torrent-Datei oder Magnet-Link hier ablegen
        </div>
      )}
    </div>
  )
}

function Sidebar() {
  const view = useApp((s) => s.view)
  const filter = useApp((s) => s.filter)
  const torrents = useApp((s) => s.torrents)
  const categories = useApp((s) => s.settings?.categories ?? NO_CATEGORIES)
  const go = (v: View, f?: Filter) => useApp.setState(f ? { view: v, filter: f } : { view: v })

  const counts = useMemo(() => {
    const fs: Filter[] = ['all', 'downloading', 'seeding', 'done', 'active', 'paused', 'queued', 'error']
    return Object.fromEntries(fs.map((f) => [f, torrents.filter((t) => matchesFilter(t, f)).length])) as Record<string, number>
  }, [torrents])
  const usedCats = useMemo(() => {
    const set = new Set([...categories, ...torrents.map((t) => t.category).filter(Boolean)])
    return [...set].filter((c) => torrents.some((t) => t.category === c))
  }, [categories, torrents])

  const Item = ({ icon, label, active, onClick, count }: { icon: React.ReactNode; label: string; active: boolean; onClick: () => void; count?: number }) => (
    <button
      onClick={onClick}
      className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[13px] ${active ? 'bg-white/10 text-ink' : 'text-muted hover:bg-white/5 hover:text-ink'}`}
    >
      <span className="shrink-0">{icon}</span>
      <span className="flex-1 truncate">{label}</span>
      {count !== undefined && count > 0 && <span className="tnum text-xs text-muted">{count}</span>}
    </button>
  )

  const fItem = (f: Filter, label: string, icon: React.ReactNode) => (
    <Item key={f} icon={icon} label={label} count={counts[f]} active={view === 'torrents' && filter === f} onClick={() => go('torrents', f)} />
  )

  return (
    <aside className="flex w-56 shrink-0 flex-col border-r border-white/10 bg-surface">
      <div className="flex items-center gap-2 px-4 py-3.5">
        <div className="flex h-7 w-7 items-center justify-center rounded-full bg-accent">
          <Download size={15} className="text-white" />
        </div>
        <span className="text-[15px] font-semibold">Torrentscope</span>
      </div>
      <nav className="min-h-0 flex-1 space-y-4 overflow-auto px-2 pb-3">
        <div className="space-y-0.5">
          {fItem('all', 'Alle Torrents', <Layers size={15} />)}
          {fItem('downloading', 'Lädt herunter', <ArrowDown size={15} />)}
          {fItem('seeding', 'Seeding', <Sprout size={15} />)}
          {fItem('done', 'Abgeschlossen', <CheckCircle2 size={15} />)}
          {fItem('active', 'Aktiv', <Zap size={15} />)}
          {fItem('paused', 'Pausiert', <PauseCircle size={15} />)}
          {fItem('queued', 'Warteschlange', <ListOrdered size={15} />)}
          {fItem('error', 'Probleme', <AlertCircle size={15} />)}
        </div>
        {usedCats.length > 0 && (
          <div className="space-y-0.5">
            <div className="px-2.5 pb-1 text-[11px] font-semibold tracking-wide text-muted uppercase">Kategorien</div>
            {usedCats.map((c) => (
              <Item
                key={c}
                icon={<Tag size={15} />}
                label={c}
                count={torrents.filter((t) => t.category === c).length}
                active={view === 'torrents' && filter === `cat:${c}`}
                onClick={() => go('torrents', `cat:${c}`)}
              />
            ))}
          </div>
        )}
        <div className="space-y-0.5">
          <div className="px-2.5 pb-1 text-[11px] font-semibold tracking-wide text-muted uppercase">Werkzeuge</div>
          <Item icon={<Gauge size={15} />} label="Dashboard" active={view === 'dashboard'} onClick={() => go('dashboard')} />
          <Item icon={<ScrollText size={15} />} label="Logs" active={view === 'logs'} onClick={() => go('logs')} />
          <Item icon={<FilePlus2 size={15} />} label="Torrent erstellen" active={view === 'create'} onClick={() => go('create')} />
          <Item icon={<SettingsIcon size={15} />} label="Einstellungen" active={view === 'settings'} onClick={() => go('settings')} />
        </div>
      </nav>
    </aside>
  )
}

function StatusBar() {
  const g = useApp((s) => s.global)
  const last = useApp((s) => s.globalHistory.at(-1))
  const problems = useApp((s) => s.torrents.filter((t) => matchesFilter(t, 'error')).length)
  return (
    <footer className="tnum flex h-7 shrink-0 items-center gap-5 border-t border-white/10 bg-surface px-3 text-xs text-muted">
      <span className="inline-flex items-center gap-1.5">
        <ArrowDown size={12} className="text-s-down" /> {speed(last?.down) === '–' ? '0 B/s' : speed(last?.down)}
        {g?.limits.down ? <span className="text-[11px]">({num(g.limits.down)} KiB/s)</span> : null}
      </span>
      <span className="inline-flex items-center gap-1.5">
        <ArrowUp size={12} className="text-s-up" /> {speed(last?.up) === '–' ? '0 B/s' : speed(last?.up)}
        {g?.limits.noUpload ? (
          <span className="text-[11px]" title="Nur herunterladen: kein Upload an andere Peers">(gesperrt)</span>
        ) : g?.limits.up ? (
          <span className="text-[11px]">({num(g.limits.up)} KiB/s)</span>
        ) : null}
      </span>
      {g?.limits.alt && <span className="text-warning">Zeitplan-Limit aktiv</span>}
      <span className="inline-flex items-center gap-1.5">
        <Network size={12} /> {last?.peers ?? 0} Peers · DHT {g?.dhtNodes ?? 0} Knoten
      </span>
      <span className="inline-flex items-center gap-1.5">
        <HardDrive size={12} /> R {speed(last?.diskRead) === '–' ? '0 B/s' : speed(last?.diskRead)} · W {speed(last?.diskWrite) === '–' ? '0 B/s' : speed(last?.diskWrite)}
      </span>
      <span className="inline-flex items-center gap-1.5">
        <Activity size={12} /> {num(g?.logRate ?? 0)} Log/s
      </span>
      {problems > 0 && (
        <button
          className="inline-flex items-center gap-1.5 rounded px-1.5 text-warning hover:bg-white/5"
          title="Torrents mit Problemen anzeigen"
          onClick={() => useApp.setState({ view: 'torrents', filter: 'error' })}
        >
          <TriangleAlert size={12} /> {problems} {problems === 1 ? 'Problem' : 'Probleme'}
        </button>
      )}
      <span className="ml-auto inline-flex items-center gap-3">
        <button className="hover:text-ink" title="Tastenkürzel (F1)" onClick={() => useApp.setState({ shortcutsOpen: true })}>
          F1 Kürzel
        </button>
        <span>
          <Download size={12} className="mr-1 inline" />
          heute {bytes(g?.todayDownloaded)} · <Upload size={12} className="mr-1 inline" />
          {bytes(g?.todayUploaded)}
        </span>
        <span>frei: {bytes(g?.freeSpace)}</span>
        <span>Port {g?.port || '–'}</span>
      </span>
    </footer>
  )
}

function Toasts() {
  const toasts = useApp((s) => s.toasts)
  const dismiss = useApp((s) => s.dismissToast)
  const icon = { info: <Info size={16} className="text-accent" />, success: <CheckCircle2 size={16} className="text-good" />, warn: <TriangleAlert size={16} className="text-warning" />, error: <AlertCircle size={16} className="text-critical" /> }
  return (
    <div className="fixed right-4 bottom-10 z-[70] flex w-96 flex-col gap-2">
      {toasts.map((t) => (
        <div key={t.id} className="flex items-start gap-2.5 rounded-lg border border-white/10 bg-surface-2 px-3 py-2.5 text-[13px] shadow-2xl">
          <span className="mt-0.5">{icon[t.kind]}</span>
          <span className="min-w-0 flex-1 break-words">{t.text}</span>
          {t.action && (
            <button
              className="btn-primary px-2 py-0.5 text-xs"
              onClick={() => {
                t.action!.run()
                dismiss(t.id)
              }}
            >
              {t.action.label}
            </button>
          )}
          <button className="text-muted hover:text-ink" onClick={() => dismiss(t.id)}>
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  )
}
