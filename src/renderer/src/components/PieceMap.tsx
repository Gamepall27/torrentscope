import { useEffect, useMemo, useRef, useState } from 'react'

const STATE_COLORS = ['#303030', '#338ced', '#d28e05', '#dc3c3d', '#1f1f1f'] // fehlt, vorhanden, lädt, Hash-Fehler, nicht gewählt
const STATE_LABELS = ['Fehlt', 'Vorhanden', 'Wird geladen', 'Hash-Fehler', 'Nicht ausgewählt']
// Sequenzielle Blau-Rampe (Verfügbarkeit): wenige Kopien → dunkel, viele → hell
const RAMP = ['#0e3d7e', '#0f4a96', '#1757ac', '#1b64be', '#2370cd', '#257de0', '#338ced', '#519ced', '#6aabf1', '#84b9f3', '#9dc8f7', '#b6d5f8', '#cce3fd']

type Nums = ArrayLike<number>

/** Schneller Fingerabdruck (FNV-1a), damit nur bei echten Änderungen neu gezeichnet wird */
function fingerprint(a: Nums, b: Nums): number {
  let h = 2166136261
  for (let i = 0; i < a.length; i++) h = Math.imul(h ^ a[i], 16777619)
  for (let i = 0; i < b.length; i++) h = Math.imul(h ^ b[i], 16777619)
  return h >>> 0
}

export function PieceMap({ pieces, availability, mode }: { pieces: Nums; availability: Nums; mode: 'state' | 'availability' }) {
  const wrap = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [width, setWidth] = useState(800)
  const [hover, setHover] = useState<{ i: number; x: number; y: number } | null>(null)

  useEffect(() => {
    const el = wrap.current
    if (!el) return
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const n = pieces.length
  // Kästchengröße abhängig von der Anzahl
  const cell = n > 20000 ? 3 : n > 8000 ? 5 : n > 2000 ? 8 : n > 500 ? 12 : 16
  const gap = cell >= 8 ? 2 : 1
  const perRow = Math.max(1, Math.floor((width + gap) / (cell + gap)))
  const rows = Math.ceil(n / perRow)
  const height = rows * (cell + gap)
  // Schleife statt Math.max(...arr): Spread sprengt bei sehr vielen Pieces den Call-Stack
  const { maxAvail, counts, sig } = useMemo(() => {
    let max = 1
    for (let i = 0; i < availability.length; i++) if (availability[i] > max) max = availability[i]
    const c = [0, 0, 0, 0, 0]
    for (let i = 0; i < pieces.length; i++) c[pieces[i]] = (c[pieces[i]] ?? 0) + 1
    return { maxAvail: max, counts: c, sig: fingerprint(pieces, availability) }
  }, [pieces, availability])
  // Aktuelle Daten für das Zeichnen; das Effekt-Neuzeichnen hängt nur am Fingerabdruck
  const data = useRef({ pieces, availability })
  data.current = { pieces, availability }

  useEffect(() => {
    const c = canvas.current
    if (!c) return
    const dpr = window.devicePixelRatio || 1
    c.width = width * dpr
    c.height = height * dpr
    c.style.width = `${width}px`
    c.style.height = `${height}px`
    const ctx = c.getContext('2d')!
    ctx.scale(dpr, dpr)
    ctx.clearRect(0, 0, width, height)
    const { pieces, availability } = data.current
    for (let i = 0; i < n; i++) {
      const x = (i % perRow) * (cell + gap)
      const y = Math.floor(i / perRow) * (cell + gap)
      if (mode === 'state') ctx.fillStyle = STATE_COLORS[pieces[i]] ?? '#303030'
      else {
        const a = availability[i] ?? 0
        ctx.fillStyle = a === 0 ? '#3a1c1c' : RAMP[Math.min(RAMP.length - 1, Math.round(((a - 1) / Math.max(1, maxAvail - 1)) * (RAMP.length - 1)))]
      }
      if (cell >= 8) {
        ctx.beginPath()
        ctx.roundRect(x, y, cell, cell, 2)
        ctx.fill()
      } else ctx.fillRect(x, y, cell, cell)
    }
  }, [sig, mode, width, height, n, perRow, cell, gap, maxAvail])

  const onMove = (e: React.MouseEvent) => {
    const r = canvas.current!.getBoundingClientRect()
    const x = e.clientX - r.left
    const y = e.clientY - r.top
    const col = Math.floor(x / (cell + gap))
    const row = Math.floor(y / (cell + gap))
    const i = row * perRow + col
    if (col < perRow && i >= 0 && i < n) setHover({ i, x: e.clientX, y: e.clientY })
    else setHover(null)
  }

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-4 text-xs text-muted">
        {mode === 'state' ? (
          STATE_LABELS.map((l, i) => (
            <span key={l} className="inline-flex items-center gap-1.5">
              <span className="inline-block h-3 w-3 rounded-sm" style={{ background: STATE_COLORS[i], outline: i === 4 ? '1px solid #303030' : undefined }} />
              {l} <span className="tnum text-ink">{counts[i] ?? 0}</span>
            </span>
          ))
        ) : (
          <span className="inline-flex items-center gap-2">
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-3 w-3 rounded-sm" style={{ background: '#3a1c1c' }} />
              bei keinem Peer
            </span>
            <span>1</span>
            <span className="inline-flex h-3 w-40 overflow-hidden rounded-sm">
              {RAMP.map((c) => (
                <span key={c} className="h-full flex-1" style={{ background: c }} />
              ))}
            </span>
            <span>{maxAvail} Peers</span>
          </span>
        )}
      </div>
      <div ref={wrap} className="relative">
        <canvas ref={canvas} onMouseMove={onMove} onMouseLeave={() => setHover(null)} />
        {hover && (
          <div
            className="pointer-events-none fixed z-50 rounded-md border border-white/10 bg-surface-2 px-2.5 py-1.5 text-xs shadow-xl"
            style={{ left: hover.x + 14, top: hover.y + 14 }}
          >
            <div className="font-medium">Piece #{hover.i}</div>
            <div className="text-muted">{STATE_LABELS[pieces[hover.i]]}</div>
            <div className="text-muted">Bei {availability[hover.i] ?? 0} verbundenen Peers</div>
          </div>
        )}
      </div>
    </div>
  )
}
