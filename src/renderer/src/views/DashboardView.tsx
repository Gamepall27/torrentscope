import { useMemo, useState } from 'react'
import { Bar, BarChart, CartesianGrid, Cell, LabelList, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import type { TorrentStatus } from '@shared/types'
import { useApp } from '@/store/app'
import { axisSpeed, bytes, countryName, dateTime, num, speed, STATUS_COLOR, STATUS_LABEL } from '@/lib/format'
import { RangePicker, TimeChart, type RangeSec } from '@/components/TimeChart'
import { Stat } from '@/components/ui'
import { pieSlices, type PieSlice } from '@/lib/countryPie'

export function DashboardView() {
  const history = useApp((s) => s.globalHistory)
  const global = useApp((s) => s.global)
  const torrents = useApp((s) => s.torrents)
  const [range, setRange] = useState<RangeSec>(300)
  const last = history.at(-1)

  const countries = useMemo(() => countryRows(global?.countries, 9), [global?.countries])
  const cumulative = useMemo(() => pieSlices(global?.countryConnections), [global?.countryConnections])
  const cumulativeTotal = useMemo(
    () => Object.values(global?.countryConnections ?? {}).reduce((a, n) => a + n, 0),
    [global?.countryConnections]
  )
  const [confirmReset, setConfirmReset] = useState(false)

  const statusCounts = useMemo(() => {
    const m = new Map<TorrentStatus, number>()
    for (const t of torrents) m.set(t.status, (m.get(t.status) ?? 0) + 1)
    return [...m.entries()].sort((a, b) => b[1] - a[1])
  }, [torrents])

  const peak = useMemo(() => history.reduce((a, s) => Math.max(a, s.down), 0), [history])

  return (
    <div className="h-full overflow-auto p-4">
      <div className="mb-4 grid grid-cols-[minmax(260px,1.2fr)_repeat(4,minmax(0,1fr))] gap-3">
        <div className="card row-span-2 flex flex-col justify-center px-5 py-4">
          <div className="text-xs text-muted">Download gerade</div>
          <div className="mt-1 text-5xl font-semibold">{last && last.down >= 1 ? speed(last.down) : '0 B/s'}</div>
          <div className="mt-2 text-xs text-muted">
            Spitze in der letzten Stunde: {speed(peak, '0 B/s')} · ↑ {speed(last?.up, '0 B/s')}
          </div>
        </div>
        <Stat label="Heute heruntergeladen" value={bytes(global?.todayDownloaded)} sub={`hochgeladen ${bytes(global?.todayUploaded)}`} />
        <Stat label="Insgesamt heruntergeladen" value={bytes(global?.totalDownloaded)} sub={`hochgeladen ${bytes(global?.totalUploaded)}`} />
        <Stat label="Verbundene Peers" value={num(last?.peers ?? 0)} sub={`${global?.dhtNodes ?? 0} DHT-Knoten`} />
        <Stat
          label="Disk-I/O gerade"
          value={speed(last?.diskWrite, '0 B/s')}
          sub={`Lesen ${speed(last?.diskRead, '0 B/s')} · Ø ${(last?.diskMs ?? 0).toFixed(1)} ms/Op`}
        />
        <Stat label="Torrents" value={num(torrents.length)} sub={`${torrents.filter((t) => t.status === 'downloading').length} laden · ${torrents.filter((t) => t.status === 'seeding').length} seeden`} />
        <Stat label="Freier Speicher (Standardordner)" value={bytes(global?.freeSpace)} sub={`Port ${global?.port ?? '–'}${global?.utpAvailable ? ' · uTP' : ' · nur TCP'}`} />
        <Stat
          label="Bandbreitenlimit"
          value={global?.limits.down ? `${num(global.limits.down)} KiB/s` : 'unbegrenzt'}
          sub={`Upload ${global?.limits.noUpload ? 'gesperrt (nur herunterladen)' : global?.limits.up ? `${num(global.limits.up)} KiB/s` : 'unbegrenzt'}${global?.limits.alt ? ' · Zeitplan aktiv' : ''}`}
        />
        <Stat
          label="Torrentscope selbst"
          value={global?.proc ? `${num(global.proc.totalMB)} MB RAM` : '–'}
          sub={`CPU ${num(global?.proc?.cpu ?? 0, 0)} % · Oberfläche ${num(global?.proc?.rendererMB ?? 0)} MB · ${num(global?.logRate ?? 0, 0)} Logs/s`}
        />
      </div>

      <div className="grid grid-cols-2 gap-3">
        <TimeChart
          title="Geschwindigkeit (alle Torrents)"
          data={history}
          range={range}
          format={axisSpeed}
          height={220}
          series={[
            { key: 'down', label: 'Download', color: '#338ced' },
            { key: 'up', label: 'Upload', color: '#e76624' }
          ]}
          right={<RangePicker value={range} onChange={setRange} />}
        />
        <TimeChart
          title="Disk-Durchsatz"
          data={history}
          range={range}
          format={axisSpeed}
          height={220}
          series={[
            { key: 'diskRead', label: 'Lesen', color: '#00a888' },
            { key: 'diskWrite', label: 'Schreiben', color: '#d28e05' }
          ]}
        />
        <TimeChart title="Verbundene Peers" data={history} range={range} format={(v) => num(v)} height={200} series={[{ key: 'peers', label: 'Peers', color: '#9887ef' }]} />

        <div className="card p-3">
          <div className="mb-2 text-[13px] font-medium">Peers nach Land</div>
          {countries.length ? (
            <CountryBars rows={countries} unit="Peers" />
          ) : (
            <div className="py-10 text-center text-[13px] text-muted">Keine verbundenen Peers (oder GeoIP wird noch geladen).</div>
          )}
        </div>

        <div className="card col-span-2 p-3">
          <div className="mb-1 flex items-center gap-3">
            <div className="text-[13px] font-medium">Verbindungen nach Land (gesamt)</div>
            <div className="text-xs text-muted">
              <span className="tnum">{num(cumulativeTotal)}</span> Verbindungen seit {dateTime(global?.countryConnectionsSince)}
            </div>
            <div className="ml-auto flex items-center gap-2">
              {confirmReset ? (
                <>
                  <span className="text-xs text-muted">Zählung wirklich zurücksetzen?</span>
                  <button
                    className="btn text-[#eb6263]"
                    onClick={() => {
                      setConfirmReset(false)
                      void window.api.resetCountryStats()
                    }}
                  >
                    Zurücksetzen
                  </button>
                  <button className="btn" onClick={() => setConfirmReset(false)}>
                    Abbrechen
                  </button>
                </>
              ) : (
                <button className="btn-ghost" disabled={!cumulativeTotal} onClick={() => setConfirmReset(true)}>
                  Zurücksetzen
                </button>
              )}
            </div>
          </div>
          <div className="mb-2 text-xs text-muted">
            Jede neue Peer-Verbindung zählt einmal für das Land des Peers, unabhängig davon, wie lange sie besteht. Verbindet sich derselbe Peer später
            erneut, zählt das als weitere Verbindung. Web-Seeds werden nicht gezählt. Die Zählung bleibt über Neustarts erhalten.
          </div>
          {cumulative.length ? (
            <CountryPie slices={cumulative} total={cumulativeTotal} />
          ) : (
            <div className="py-10 text-center text-[13px] text-muted">Noch keine Verbindungen gezählt.</div>
          )}
        </div>

        <div className="card col-span-2 p-3">
          <div className="mb-2 text-[13px] font-medium">Torrents nach Status</div>
          {torrents.length ? (
            <>
              <div className="flex h-7 w-full gap-0.5 overflow-hidden rounded">
                {statusCounts.map(([s, n]) => (
                  <div
                    key={s}
                    className="flex items-center rounded px-2 text-xs font-medium"
                    style={{ flex: n, background: STATUS_COLOR[s], color: s === 'checking' || s === 'retrying' ? '#0b0b0b' : '#ffffff' }}
                    title={`${STATUS_LABEL[s]}: ${n}`}
                  >
                    {n / torrents.length > 0.08 ? `${Math.round((n / torrents.length) * 100)} %` : ''}
                  </div>
                ))}
              </div>
              <div className="mt-2 flex flex-wrap gap-4 text-xs text-muted">
                {statusCounts.map(([s, n]) => (
                  <span key={s} className="inline-flex items-center gap-1.5">
                    <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: STATUS_COLOR[s] }} />
                    {STATUS_LABEL[s]} <span className="tnum text-ink">{n}</span>
                  </span>
                ))}
              </div>
            </>
          ) : (
            <div className="text-[13px] text-muted">Noch keine Torrents.</div>
          )}
        </div>
      </div>
    </div>
  )
}

type CountryRow = { code: string; label: string; n: number }

/** Länder absteigend sortiert; alles nach den ersten `top` Einträgen wird zu „Weitere“ zusammengefasst. */
function countryRows(counts: Record<string, number> | undefined, top: number): CountryRow[] {
  const entries = Object.entries(counts ?? {}).sort((a, b) => b[1] - a[1])
  const rest = entries.slice(top).reduce((a, [, n]) => a + n, 0)
  const rows = entries.slice(0, top).map(([c, n]) => ({ code: c, label: countryName(c), n }))
  if (rest) rows.push({ code: 'other', label: `Weitere (${entries.length - top} Länder)`, n: rest })
  return rows
}

function CountryBars({ rows, unit, color = '#338ced' }: { rows: CountryRow[]; unit: string; color?: string }) {
  return (
    <div style={{ height: Math.max(120, rows.length * 30 + 20) }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={rows} layout="vertical" margin={{ top: 0, right: 56, bottom: 0, left: 0 }} barCategoryGap={6}>
          <CartesianGrid horizontal={false} stroke="#303030" />
          <XAxis type="number" allowDecimals={false} stroke="#474747" tick={{ fill: '#9c9c9c', fontSize: 11 }} tickLine={false} />
          <YAxis type="category" dataKey="label" width={170} stroke="#474747" tick={{ fill: '#efefef', fontSize: 12 }} tickLine={false} axisLine={false} />
          <Tooltip
            cursor={{ fill: 'rgba(255,255,255,0.04)' }}
            content={({ active, payload }) =>
              active && payload?.length ? (
                <div className="rounded-md border border-white/10 bg-surface-2 px-3 py-2 text-xs shadow-xl">
                  {String(payload[0].payload.label)}: <span className="tnum">{num(Number(payload[0].value))}</span> {unit}
                </div>
              ) : null
            }
          />
          <Bar dataKey="n" fill={color} maxBarSize={20} radius={[0, 4, 4, 0]} isAnimationActive={false}>
            <LabelList dataKey="n" position="right" fill="#efefef" fontSize={12} formatter={(v: unknown) => num(Number(v))} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  )
}

const PIE_COLORS = ['#338ced', '#00a888', '#e76624', '#9887ef', '#d28e05', '#e0559b', '#3fb8d4', '#7bb33b', '#c9a227']
const OTHER_COLOR = '#5c5c5c'
const OTHER_SHADES = ['#6b6b6b', '#5c5c5c', '#4d4d4d', '#7a7a7a', '#555555', '#646464']

function sliceLabel(s: PieSlice): string {
  return s.code === 'other' ? `Andere (${s.countries} Länder)` : countryName(s.code)
}

const pct1 = (share: number) => `${num(share * 100, share < 0.1 ? 1 : 0)} %`

function CountryPie({ slices, total }: { slices: PieSlice[]; total: number }) {
  // Tabelle: kleine Länder als „Andere“ zusammengefasst
  const legend = slices.map((s, i) => ({
    ...s,
    label: sliceLabel(s),
    color: s.code === 'other' ? OTHER_COLOR : PIE_COLORS[i % PIE_COLORS.length]
  }))
  // Diagramm: jedes Land einzeln; die Länder aus „Andere“ in Grautönen
  const data = legend.flatMap((s) =>
    s.members
      ? s.members.map((m, j) => ({ ...m, label: countryName(m.code), color: OTHER_SHADES[j % OTHER_SHADES.length] }))
      : [s]
  )
  return (
    <div className="flex items-center gap-6">
      <div className="relative h-[240px] w-[240px] shrink-0">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie
              data={data}
              dataKey="n"
              nameKey="label"
              innerRadius={62}
              outerRadius={112}
              paddingAngle={data.length > 1 && data.length <= 40 ? 1 : 0}
              stroke="none"
              startAngle={90}
              endAngle={-270}
              isAnimationActive={false}
            >
              {data.map((d) => (
                <Cell key={d.code} fill={d.color} />
              ))}
            </Pie>
            <Tooltip
              content={({ active, payload }) =>
                active && payload?.length ? (
                  <div className="rounded-md border border-white/10 bg-surface-2 px-3 py-2 text-xs shadow-xl">
                    {String(payload[0].payload.label)}: <span className="tnum">{num(Number(payload[0].value))}</span> Verbindungen (
                    {pct1(Number(payload[0].payload.share))})
                  </div>
                ) : null
              }
            />
          </PieChart>
        </ResponsiveContainer>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          <div className="tnum text-xl font-semibold">{num(total)}</div>
          <div className="text-xs text-muted">Verbindungen</div>
        </div>
      </div>
      <ul className="grid min-w-0 flex-1 grid-cols-[auto_1fr_auto_auto] items-center gap-x-3 gap-y-1.5 text-[13px]">
        {legend.map((d) => (
          <li key={d.code} className="contents">
            <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: d.color }} />
            <span className="truncate">{d.label}</span>
            <span className="tnum text-right">{num(d.n)}</span>
            <span className="tnum w-14 text-right text-muted">{pct1(d.share)}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
