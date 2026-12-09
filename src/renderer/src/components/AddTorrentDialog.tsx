import { useEffect, useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { AlertTriangle, FileUp, FolderOpen, HardDrive, Link2, Loader2, Magnet } from 'lucide-react'
import type { FilePriority, InspectedTorrent, TorrentSource } from '@shared/types'
import { useApp } from '@/store/app'
import { bytes } from '@/lib/format'
import { FileTree } from './FileTree'
import { Modal, Tabs, Toggle } from './ui'

type Mode = 'magnet' | 'file' | 'url'

export function AddTorrentDialog() {
  const { addDialog, settings } = useApp(useShallow((s) => ({ addDialog: s.addDialog, settings: s.settings })))
  const close = () => useApp.setState({ addDialog: { open: false } })
  const [queue, setQueue] = useState<TorrentSource[]>([])
  const [mode, setMode] = useState<Mode>(addDialog.mode ?? 'magnet')
  const [input, setInput] = useState('')
  const [info, setInfo] = useState<InspectedTorrent | null>(null)
  const [source, setSource] = useState<TorrentSource | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [savePath, setSavePath] = useState(settings?.downloadDir ?? '')
  const [prios, setPrios] = useState<FilePriority[]>([])
  const [category, setCategory] = useState('')
  const [tags, setTags] = useState('')
  const [sequential, setSequential] = useState(false)
  const [paused, setPaused] = useState(false)
  const [selectLater, setSelectLater] = useState(true)
  const [space, setSpace] = useState<{ free: number; total: number } | null>(null)
  const [busy, setBusy] = useState(false)

  // Startquelle aus dem Store übernehmen
  useEffect(() => {
    if (addDialog.source) void load(addDialog.source)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addDialog.source])

  useEffect(() => {
    let cancelled = false
    if (!savePath) return
    const t = setTimeout(async () => {
      const s = await window.api.diskSpace(savePath)
      if (!cancelled) setSpace(s)
    }, 250)
    return () => {
      cancelled = true
      clearTimeout(t)
    }
  }, [savePath])

  const load = async (src: TorrentSource) => {
    setMode(src.type)
    setInput(src.value)
    setError('')
    setInfo(null)
    setLoading(true)
    try {
      const res = await window.api.inspect(src)
      setInfo(res)
      setSource(src.type === 'url' && res.torrentFile ? { type: 'file', value: res.torrentFile } : src)
      setPrios(res.files.map(() => 2))
    } catch (e) {
      setError((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    } finally {
      setLoading(false)
    }
  }

  const pickFiles = async () => {
    const files = await window.api.chooseTorrentFiles()
    if (!files.length) return
    setQueue(files.slice(1).map((f) => ({ type: 'file', value: f })))
    void load({ type: 'file', value: files[0] })
  }

  const wanted = useMemo(() => {
    if (!info) return 0
    return info.files.reduce((a, f, i) => a + (prios[i] ? f.length : 0), 0)
  }, [info, prios])

  const lowSpace = space && wanted > space.free

  const submit = async () => {
    if (!source || !savePath) return
    setBusy(true)
    try {
      await window.api.add({
        source,
        savePath,
        priorities: info?.files.length ? prios : undefined,
        selectAfterMetadata: source.type === 'magnet' && selectLater,
        category,
        tags: tags
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
        sequential,
        paused
      })
      useApp.getState().toast({ kind: 'success', text: `Hinzugefügt: ${info?.name ?? 'Torrent'}` })
      if (queue.length) {
        const [next, ...rest] = queue
        setQueue(rest)
        void load(next)
      } else close()
    } catch (e) {
      setError((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title={queue.length ? `Torrent hinzufügen (noch ${queue.length} weitere)` : 'Torrent hinzufügen'}
      onClose={close}
      width={860}
      footer={
        <>
          {lowSpace && (
            <span className="mr-auto inline-flex items-center gap-1.5 text-xs text-warning">
              <AlertTriangle size={14} /> Nicht genug freier Speicherplatz
            </span>
          )}
          <button className="btn" onClick={close}>
            Abbrechen
          </button>
          <button className="btn-primary" disabled={!source || !savePath || busy || loading || info?.alreadyAdded} onClick={submit}>
            {busy && <Loader2 size={14} className="animate-spin" />}
            {paused ? 'Hinzufügen (pausiert)' : 'Hinzufügen & starten'}
          </button>
        </>
      }
    >
      <Tabs<Mode>
        tabs={[
          { id: 'magnet', label: <span className="inline-flex items-center gap-1.5"><Magnet size={14} />Magnet-Link</span> },
          { id: 'file', label: <span className="inline-flex items-center gap-1.5"><FileUp size={14} />.torrent-Datei</span> },
          { id: 'url', label: <span className="inline-flex items-center gap-1.5"><Link2 size={14} />URL</span> }
        ]}
        value={mode}
        onChange={(m) => {
          setMode(m)
          setInput('')
          setInfo(null)
          setSource(null)
          setError('')
        }}
      />
      <div className="mt-4 flex gap-2">
        {mode === 'file' ? (
          <>
            <input className="input" readOnly value={input} placeholder="Keine Datei gewählt" />
            <button className="btn shrink-0" onClick={pickFiles}>
              <FolderOpen size={14} /> Durchsuchen …
            </button>
          </>
        ) : (
          <>
            <input
              className="input font-mono text-xs"
              autoFocus
              value={input}
              placeholder={mode === 'magnet' ? 'magnet:?xt=urn:btih:…' : 'https://example.org/datei.torrent'}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && input && load({ type: mode, value: input })}
            />
            <button className="btn shrink-0" disabled={!input || loading} onClick={() => load({ type: mode, value: input })}>
              {loading ? <Loader2 size={14} className="animate-spin" /> : null}
              Prüfen
            </button>
          </>
        )}
      </div>

      {error && <div className="mt-3 rounded-md border border-critical/40 bg-critical/10 px-3 py-2 text-[13px]">⚠ {error}</div>}
      {info?.alreadyAdded && (
        <div className="mt-3 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-[13px]">Dieser Torrent ist bereits in der Liste.</div>
      )}

      {info && (
        <div className="mt-4 grid grid-cols-[1fr_300px] gap-5">
          <div className="min-w-0">
            <div className="mb-1 truncate text-[15px] font-semibold" title={info.name}>
              {info.name}
            </div>
            <div className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
              {info.length > 0 && <span>{bytes(info.length)} gesamt</span>}
              {info.files.length > 0 && <span>{info.files.length} Datei(en)</span>}
              {info.numPieces > 0 && (
                <span>
                  {info.numPieces} Pieces à {bytes(info.pieceLength)}
                </span>
              )}
              {info.private && <span className="text-warning">Privater Torrent (kein DHT/PEX)</span>}
              <span className="font-mono">{info.infoHash}</span>
            </div>
            {info.comment && <div className="mb-3 rounded-md bg-white/5 px-3 py-2 text-xs text-muted">{info.comment}</div>}
            {info.files.length > 0 ? (
              <div className="max-h-80 overflow-auto rounded-md border border-white/10">
                <FileTree
                  files={info.files.map((f, i) => ({ index: i, path: f.path, length: f.length, priority: prios[i] ?? 2 }))}
                  onPriority={(idx, p) => setPrios((old) => old.map((v, i) => (idx.includes(i) ? p : v)))}
                />
              </div>
            ) : (
              <div className="rounded-md border border-white/10 p-3 text-[13px] text-muted">
                Ein Magnet-Link enthält noch keine Dateiliste. Die Metadaten werden von Peers geladen.
                <Toggle
                  checked={selectLater}
                  onChange={setSelectLater}
                  label="Dateien auswählen, sobald die Metadaten da sind"
                  hint="Der Download startet erst nach deiner Auswahl."
                />
              </div>
            )}
          </div>

          <div className="space-y-3">
            <div>
              <label className="label">Speicherort</label>
              <div className="flex gap-1.5">
                <input className="input text-xs" value={savePath} onChange={(e) => setSavePath(e.target.value)} />
                <button
                  className="btn shrink-0"
                  title="Ordner wählen"
                  onClick={async () => {
                    const d = await window.api.chooseDirectory(savePath)
                    if (d) setSavePath(d)
                  }}
                >
                  <FolderOpen size={14} />
                </button>
              </div>
              {settings && settings.recentDirs.length > 0 && (
                <select className="input mt-1.5 text-xs" value="" onChange={(e) => e.target.value && setSavePath(e.target.value)}>
                  <option value="">Zuletzt verwendet …</option>
                  {[settings.downloadDir, ...settings.recentDirs.filter((d) => d !== settings.downloadDir)].map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              )}
              {space && (
                <div className={`mt-1.5 flex items-center gap-1.5 text-xs ${lowSpace ? 'text-warning' : 'text-muted'}`}>
                  <HardDrive size={12} />
                  {bytes(space.free)} frei von {bytes(space.total)}
                  {wanted > 0 && <> · benötigt {bytes(wanted)}</>}
                </div>
              )}
            </div>
            <div>
              <label className="label">Kategorie</label>
              <input className="input" list="categories" value={category} onChange={(e) => setCategory(e.target.value)} placeholder="keine" />
              <datalist id="categories">
                {settings?.categories.map((c) => <option key={c} value={c} />)}
              </datalist>
            </div>
            <div>
              <label className="label">Tags (mit Komma getrennt)</label>
              <input className="input" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="z. B. 4k, wichtig" />
            </div>
            <Toggle checked={sequential} onChange={setSequential} label="Sequenziell laden" hint="Gut für Vorschau/Streaming, schlechter für den Schwarm" />
            <Toggle checked={paused} onChange={setPaused} label="Pausiert hinzufügen" />
          </div>
        </div>
      )}
    </Modal>
  )
}

/** Dateiauswahl für Magnet-Links, nachdem die Metadaten eingetroffen sind */
export function FileSelectDialog() {
  const info = useApp((s) => s.fileSelect)
  const [prios, setPrios] = useState<FilePriority[]>([])
  useEffect(() => {
    if (info) setPrios(info.files.map(() => 2))
  }, [info])
  if (!info) return null
  const close = () => useApp.setState({ fileSelect: null })
  const wanted = info.files.reduce((a, f, i) => a + (prios[i] ? f.length : 0), 0)
  return (
    <Modal
      title={`Dateien auswählen: ${info.name}`}
      onClose={close}
      width={760}
      footer={
        <>
          <span className="mr-auto text-xs text-muted">
            {bytes(wanted)} von {bytes(info.length)} ausgewählt
          </span>
          <button className="btn" onClick={close}>
            Später
          </button>
          <button
            className="btn-primary"
            onClick={async () => {
              await window.api.setFilePriorities(info.infoHash, Object.fromEntries(prios.map((p, i) => [i, p])))
              close()
            }}
          >
            Download starten
          </button>
        </>
      }
    >
      <div className="max-h-[60vh] overflow-auto rounded-md border border-white/10">
        <FileTree
          files={info.files.map((f, i) => ({ index: i, path: f.path, length: f.length, priority: prios[i] ?? 2 }))}
          onPriority={(idx, p) => setPrios((old) => old.map((v, i) => (idx.includes(i) ? p : v)))}
        />
      </div>
    </Modal>
  )
}
