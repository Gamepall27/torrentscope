import { useState } from 'react'
import { Copy, File, Folder, Loader2 } from 'lucide-react'
import { useApp } from '@/store/app'
import { Toggle } from '@/components/ui'

const PIECE_SIZES = [0, 16, 32, 64, 128, 256, 512, 1024, 2048, 4096, 8192, 16384]
const DEFAULT_TRACKERS = ['udp://tracker.opentrackr.org:1337/announce', 'udp://open.demonii.com:1337/announce', 'udp://tracker.torrent.eu.org:451/announce']

export function CreateView() {
  const [input, setInput] = useState('')
  const [name, setName] = useState('')
  const [trackers, setTrackers] = useState(DEFAULT_TRACKERS.join('\n'))
  const [comment, setComment] = useState('')
  const [priv, setPriv] = useState(false)
  const [pieceKiB, setPieceKiB] = useState(0)
  const [seed, setSeed] = useState(true)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ magnetURI: string; torrentFile: string } | null>(null)
  const [error, setError] = useState('')

  const pick = async (kind: 'file' | 'folder') => {
    const p = await window.api.chooseFileOrFolder(kind)
    if (p) {
      setInput(p)
      setName(p.split(/[\\/]/).pop() ?? '')
    }
  }

  const create = async () => {
    const out = await window.api.chooseSaveTorrent(name || 'torrent')
    if (!out) return
    setBusy(true)
    setError('')
    setResult(null)
    try {
      const res = await window.api.createTorrent({
        input,
        name: name || undefined,
        announce: trackers
          .split('\n')
          .map((t) => t.trim())
          .filter(Boolean),
        comment,
        private: priv,
        pieceLength: pieceKiB ? pieceKiB * 1024 : undefined,
        outFile: out,
        seed
      })
      setResult(res)
      useApp.getState().toast({ kind: 'success', text: 'Torrent erstellt' })
    } catch (e) {
      setError((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="h-full overflow-auto p-6">
      <div className="mx-auto max-w-3xl space-y-5">
        <div>
          <h1 className="text-xl font-semibold">Torrent erstellen</h1>
          <p className="mt-1 text-[13px] text-muted">
            Erstellt eine .torrent-Datei aus einer Datei oder einem Ordner und seedet sie auf Wunsch sofort. Die Daten werden dabei gehasht, nicht kopiert.
          </p>
        </div>
        <div className="card space-y-4 p-5">
          <div>
            <label className="label">Quelle</label>
            <div className="flex gap-2">
              <input className="input" value={input} onChange={(e) => setInput(e.target.value)} placeholder="Datei oder Ordner wählen …" />
              <button className="btn shrink-0" onClick={() => pick('file')}>
                <File size={14} /> Datei
              </button>
              <button className="btn shrink-0" onClick={() => pick('folder')}>
                <Folder size={14} /> Ordner
              </button>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="label">Name</label>
              <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div>
              <label className="label">Piece-Größe</label>
              <select className="input" value={pieceKiB} onChange={(e) => setPieceKiB(Number(e.target.value))}>
                {PIECE_SIZES.map((s) => (
                  <option key={s} value={s}>
                    {s === 0 ? 'Automatisch' : s >= 1024 ? `${s / 1024} MiB` : `${s} KiB`}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div>
            <label className="label">Tracker (eine URL pro Zeile)</label>
            <textarea className="input h-24 font-mono text-xs" value={trackers} onChange={(e) => setTrackers(e.target.value)} />
          </div>
          <div>
            <label className="label">Kommentar</label>
            <input className="input" value={comment} onChange={(e) => setComment(e.target.value)} />
          </div>
          <Toggle checked={priv} onChange={setPriv} label="Privater Torrent" hint="Nur über Tracker, kein DHT und kein Peer-Austausch" />
          <Toggle checked={seed} onChange={setSeed} label="Nach dem Erstellen direkt seeden" />
          {error && <div className="rounded-md border border-critical/40 bg-critical/10 px-3 py-2 text-[13px]">⚠ {error}</div>}
          <div className="flex justify-end">
            <button className="btn-primary" disabled={!input || busy} onClick={create}>
              {busy && <Loader2 size={14} className="animate-spin" />}
              {busy ? 'Hashe Daten …' : 'Erstellen & speichern …'}
            </button>
          </div>
        </div>
        {result && (
          <div className="card space-y-2 p-5 text-[13px]">
            <div className="font-medium">Fertig</div>
            <div className="text-muted">
              Gespeichert unter <span className="text-ink">{result.torrentFile}</span>
            </div>
            <div className="flex items-center gap-2">
              <input className="input font-mono text-xs" readOnly value={result.magnetURI} />
              <button className="btn shrink-0" onClick={() => window.api.copyText(result.magnetURI)}>
                <Copy size={14} /> Kopieren
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
