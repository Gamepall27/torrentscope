import { useEffect, useState } from 'react'
import { ExternalLink, FolderOpen, Loader2 } from 'lucide-react'
import { useApp } from '@/store/app'
import { bytes, fileKind } from '@/lib/format'
import { listZip, type ZipEntry } from '@/lib/zip'
import { Modal } from './ui'

const TEXT_LIMIT = 512 * 1024
const HEX_LIMIT = 4096

export function PreviewModal() {
  const target = useApp((s) => s.preview)
  if (!target) return null
  const close = () => useApp.setState({ preview: null })
  const kind = fileKind(target.mime, target.name)
  const absPath = target.absPath

  return (
    <Modal
      title={target.name}
      onClose={close}
      width={1100}
      footer={
        <>
          <span className="mr-auto text-xs text-muted">
            {kind === 'video' || kind === 'audio'
              ? 'Wird während des Downloads gestreamt. Benötigte Pieces werden vorgezogen.'
              : 'Vorschau lädt gezielt die benötigten Bereiche der Datei.'}
          </span>
          {absPath && (
            <button className="btn" onClick={() => window.api.showInFolder(absPath)}>
              <FolderOpen size={14} /> Im Ordner zeigen
            </button>
          )}
          <button className="btn" onClick={() => window.api.copyText(target.url).then(() => useApp.getState().toast({ kind: 'info', text: 'Stream-URL kopiert (z. B. für VLC)' }))}>
            <ExternalLink size={14} /> Stream-URL kopieren
          </button>
          <button className="btn" onClick={close}>
            Schließen
          </button>
        </>
      }
    >
      <div className="flex min-h-[300px] items-center justify-center">
        {kind === 'video' && <MediaPreview url={target.url} video />}
        {kind === 'audio' && <MediaPreview url={target.url} />}
        {kind === 'image' && <img src={target.url} className="max-h-[70vh] max-w-full rounded-md" alt={target.name} />}
        {kind === 'pdf' && <iframe src={target.url} className="h-[70vh] w-full rounded-md bg-white" title={target.name} />}
        {kind === 'text' && <TextPreview url={target.url} name={target.name} />}
        {kind === 'zip' && <ZipPreview url={target.url} />}
        {kind === 'other' && <HexPreview url={target.url} />}
      </div>
    </Modal>
  )
}

function MediaPreview({ url, video }: { url: string; video?: boolean }) {
  const [error, setError] = useState('')
  const [waiting, setWaiting] = useState(true)
  return (
    <div className="relative w-full">
      {waiting && !error && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center gap-2 text-muted">
          <Loader2 className="animate-spin" size={18} /> Puffern … (lädt die nötigen Pieces)
        </div>
      )}
      {error ? (
        <div className="p-6 text-center text-muted">
          Dieses Format oder dieser Codec kann der eingebaute Player nicht abspielen ({error}).
          <br />
          Tipp: Datei nach dem Download extern öffnen oder die Stream-URL in VLC verwenden.
        </div>
      ) : video ? (
        <video
          src={url}
          controls
          autoPlay
          className="max-h-[70vh] w-full rounded-md bg-black"
          onWaiting={() => setWaiting(true)}
          onPlaying={() => setWaiting(false)}
          onCanPlay={() => setWaiting(false)}
          onError={(e) => setError((e.currentTarget.error?.message || 'Fehler') + '')}
        />
      ) : (
        <audio
          src={url}
          controls
          autoPlay
          className="w-full"
          onCanPlay={() => setWaiting(false)}
          onError={(e) => setError((e.currentTarget.error?.message || 'Fehler') + '')}
        />
      )}
    </div>
  )
}

function useRange(url: string, limit: number) {
  const [data, setData] = useState<Uint8Array | null>(null)
  const [total, setTotal] = useState(0)
  const [error, setError] = useState('')
  useEffect(() => {
    let cancelled = false
    fetch(url, { headers: { Range: `bytes=0-${limit - 1}` } })
      .then(async (res) => {
        if (!res.ok && res.status !== 206) throw new Error(await res.text())
        const tot = Number(res.headers.get('Content-Range')?.split('/')[1] ?? res.headers.get('Content-Length') ?? 0)
        const buf = new Uint8Array(await res.arrayBuffer())
        if (!cancelled) {
          setTotal(tot)
          setData(buf)
        }
      })
      .catch((e) => !cancelled && setError(String(e.message ?? e)))
    return () => {
      cancelled = true
    }
  }, [url, limit])
  return { data, total, error }
}

function TextPreview({ url, name }: { url: string; name: string }) {
  const { data, total, error } = useRange(url, TEXT_LIMIT)
  if (error) return <div className="text-muted">{error}</div>
  if (!data) return <Loading />
  // .nfo-Dateien sind meist CP437/Windows-1252 kodiert
  let text: string
  try {
    text = new TextDecoder(/\.nfo$/i.test(name) ? 'ibm866' : 'utf-8', { fatal: !/\.nfo$/i.test(name) }).decode(data)
  } catch {
    text = new TextDecoder('windows-1252').decode(data)
  }
  return (
    <div className="w-full">
      <pre className="max-h-[65vh] overflow-auto rounded-md bg-page p-4 font-mono text-[12px] leading-relaxed whitespace-pre-wrap select-text">{text}</pre>
      {total > data.length && <div className="mt-2 text-xs text-muted">Zeigt die ersten {bytes(data.length)} von {bytes(total)}.</div>}
    </div>
  )
}

function HexPreview({ url }: { url: string }) {
  const { data, total, error } = useRange(url, HEX_LIMIT)
  if (error) return <div className="text-muted">{error}</div>
  if (!data) return <Loading />
  const lines: string[] = []
  for (let off = 0; off < data.length; off += 16) {
    const chunk = [...data.subarray(off, off + 16)]
    const hex = chunk.map((b) => b.toString(16).padStart(2, '0')).join(' ')
    const ascii = chunk.map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join('')
    lines.push(`${off.toString(16).padStart(8, '0')}  ${hex.padEnd(48)}  ${ascii}`)
  }
  return (
    <div className="w-full">
      <div className="mb-2 text-xs text-muted">Keine passende Vorschau für diesen Dateityp. Hex-Ansicht der ersten {bytes(data.length)} von {bytes(total)}:</div>
      <pre className="max-h-[60vh] overflow-auto rounded-md bg-page p-4 font-mono text-[12px] select-text">{lines.join('\n')}</pre>
    </div>
  )
}

function ZipPreview({ url }: { url: string }) {
  const [entries, setEntries] = useState<ZipEntry[] | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    fetch(url, { method: 'HEAD' })
      .then((r) => listZip(url, Number(r.headers.get('Content-Length'))))
      .then(setEntries)
      .catch((e) => setError(String(e.message ?? e)))
  }, [url])
  if (error) return <div className="text-muted">{error}</div>
  if (!entries) return <Loading />
  const total = entries.reduce((a, e) => a + e.size, 0)
  return (
    <div className="w-full">
      <div className="mb-2 text-xs text-muted">
        {entries.length} Einträge · {bytes(total)} entpackt
      </div>
      <div className="max-h-[60vh] overflow-auto rounded-md border border-white/10">
        {entries.map((e) => (
          <div key={e.name} className="grid grid-cols-[1fr_100px_100px] gap-3 px-3 py-1 text-[13px] hover:bg-white/5">
            <span className="truncate">{e.name}</span>
            <span className="tnum text-right text-muted">{bytes(e.size)}</span>
            <span className="tnum text-right text-muted">{e.size ? `${Math.round((e.compressed / e.size) * 100)} %` : '–'}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

function Loading() {
  return (
    <div className="flex items-center gap-2 text-muted">
      <Loader2 className="animate-spin" size={18} /> Lade Daten (fehlende Pieces werden priorisiert) …
    </div>
  )
}
