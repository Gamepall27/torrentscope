import { useMemo, useState } from 'react'
import { Bar, BarChart, CartesianGrid, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import type { TorrentStatus } from '@shared/types'
import { useApp } from '@/store/app'
import { axisSpeed, bytes, countryName, num, speed, STATUS_COLOR, STATUS_LABEL } from '@/lib/format'
import { RangePicker, TimeChart, type RangeSec } from '@/components/TimeChart'
import { Stat } from '@/components/ui'

export function DashboardView() {
  const history = useApp((s) => s.globalHistory)
  const global = useApp((s) => s.global)
  const torrents = useApp((s) => s.torrents)
  const [range, setRange] = useState<RangeSec>(300)
  const last = history.at(-1)

  const countries = useMemo(() => {
    const entries = Object.entries(global?.countries ?? {}).sort((a, b) => b[1] - a[1])
    const top = entries.slice(0, 9)
    const rest = entries.slice(9).reduce((a, [, n]) => a + n, 0)
    const rows = top.map(([c, n]) => ({ code: c, label: countryName(c), n }))
    if (rest) rows.push({ code: 'other', label: 'Weitere', n: rest })
    return rows
  }, [global])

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
            <div style={{ height: Math.max(120, countries.length * 30 + 20) }}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={countries} layout="vertical" margin={{ top: 0, right: 40, bottom: 0, left: 0 }} barCategoryGap={6}>
                  <CartesianGrid horizontal={false} stroke="#303030" />
                  <XAxis type="number" allowDecimals={false} stroke="#474747" tick={{ fill: '#9c9c9c', fontSize: 11 }} tickLine={false} />
                  <YAxis type="category" dataKey="label" width={170} stroke="#474747" tick={{ fill: '#efefef', fontSize: 12 }} tickLine={false} axisLine={false} />
                  <Tooltip
                    cursor={{ fill: 'rgba(255,255,255,0.04)' }}
                    content={({ active, payload }) =>
                      active && payload?.length ? (
                        <div className="rounded-md border border-white/10 bg-surface-2 px-3 py-2 text-xs shadow-xl">
                          {String(payload[0].payload.label)}: <span className="tnum">{payload[0].value}</span> Peers
                        </div>
                      ) : null
                    }
                  />
                  <Bar dataKey="n" fill="#338ced" maxBarSize={20} radius={[0, 4, 4, 0]} isAnimationActive={false}>
                    <LabelList dataKey="n" position="right" fill="#efefef" fontSize={12} />
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="py-10 text-center text-[13px] text-muted">Keine verbundenen Peers (oder GeoIP wird noch geladen).</div>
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
