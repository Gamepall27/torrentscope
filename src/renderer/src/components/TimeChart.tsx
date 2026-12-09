import { useMemo } from 'react'
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import type { StatSample } from '@shared/types'
import { downsample } from '@/lib/downsample'

export interface Series {
  key: keyof StatSample
  label: string
  color: string
}

export const RANGES = [
  { id: 60, label: '1 min' },
  { id: 300, label: '5 min' },
  { id: 900, label: '15 min' },
  { id: 3600, label: '60 min' }
] as const

export type RangeSec = (typeof RANGES)[number]['id']

export function RangePicker({ value, onChange }: { value: RangeSec; onChange: (v: RangeSec) => void }) {
  return (
    <div className="inline-flex rounded-md border border-white/10 p-0.5">
      {RANGES.map((r) => (
        <button
          key={r.id}
          onClick={() => onChange(r.id)}
          className={`rounded px-2 py-0.5 text-xs ${value === r.id ? 'bg-white/10 text-ink' : 'text-muted hover:text-ink'}`}
        >
          {r.label}
        </button>
      ))}
    </div>
  )
}

const timeFmt = (t: number) => new Date(t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', second: '2-digit' })

/**
 * Zeitreihe als Fläche: 2px-Linien, Fläche mit ~10 % Deckkraft, eine Y-Achse,
 * Haarlinien-Gitter, Fadenkreuz-Tooltip. Legende ab zwei Serien.
 */
export function TimeChart({
  title,
  data,
  series,
  range,
  format,
  height = 180,
  right
}: {
  title: string
  data: StatSample[]
  series: Series[]
  range: number
  format: (v: number) => string
  height?: number
  right?: React.ReactNode
}) {
  const sliced = useMemo(() => {
    const cut = (data.at(-1)?.t ?? Date.now()) - range * 1000
    // Höchstens ~400 Punkte zeichnen (60 min = 3.600 Werte) – Spitzen bleiben über das Bucket-Maximum erhalten
    return downsample(
      data.filter((d) => d.t >= cut),
      series.map((s) => s.key),
      400
    )
  }, [data, range, series])

  const last = sliced.at(-1)

  return (
    <div className="card flex flex-col p-3">
      <div className="mb-2 flex items-center gap-3">
        <div className="text-[13px] font-medium">{title}</div>
        {series.length > 1 && (
          <div className="flex items-center gap-3">
            {series.map((s) => (
              <span key={String(s.key)} className="inline-flex items-center gap-1.5 text-xs text-muted">
                <span className="inline-block h-0.5 w-3 rounded" style={{ background: s.color, height: 2 }} />
                {s.label}
                {last && <span className="tnum text-ink">{format(Number(last[s.key]))}</span>}
              </span>
            ))}
          </div>
        )}
        {series.length === 1 && last && <span className="tnum text-xs text-muted">aktuell {format(Number(last[series[0].key]))}</span>}
        <div className="ml-auto">{right}</div>
      </div>
      <div style={{ height }}>
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={sliced} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke="#303030" strokeWidth={1} />
            <XAxis
              dataKey="t"
              type="number"
              scale="time"
              domain={['dataMin', 'dataMax']}
              tickFormatter={timeFmt}
              stroke="#474747"
              tick={{ fill: '#9c9c9c', fontSize: 11 }}
              tickLine={false}
              minTickGap={60}
            />
            <YAxis
              tickFormatter={format}
              stroke="#474747"
              tick={{ fill: '#9c9c9c', fontSize: 11 }}
              tickLine={false}
              axisLine={false}
              width={72}
              allowDecimals={false}
            />
            <Tooltip
              cursor={{ stroke: '#9c9c9c', strokeWidth: 1 }}
              isAnimationActive={false}
              content={({ active, payload, label }) => {
                if (!active || !payload?.length) return null
                return (
                  <div className="rounded-md border border-white/10 bg-surface-2 px-3 py-2 text-xs shadow-xl">
                    <div className="mb-1 text-muted">{timeFmt(Number(label))}</div>
                    {series.map((s) => {
                      const p = payload.find((x) => x.dataKey === s.key)
                      return (
                        <div key={String(s.key)} className="flex items-center gap-2">
                          <span className="inline-block h-2 w-2 rounded-full" style={{ background: s.color }} />
                          <span className="text-muted">{s.label}</span>
                          <span className="tnum ml-auto pl-4 text-ink">{format(Number(p?.value ?? 0))}</span>
                        </div>
                      )
                    })}
                  </div>
                )
              }}
            />
            {series.map((s) => (
              <Area
                key={String(s.key)}
                type="monotone"
                dataKey={s.key}
                name={s.label}
                stroke={s.color}
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
                fill={s.color}
                fillOpacity={0.1}
                isAnimationActive={false}
                dot={false}
                activeDot={{ r: 4, stroke: '#191919', strokeWidth: 2, fill: s.color }}
              />
            ))}
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  )
}
