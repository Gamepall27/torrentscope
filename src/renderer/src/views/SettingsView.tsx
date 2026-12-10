import { useEffect, useState, type ReactNode } from 'react'
import { FolderOpen, Save } from 'lucide-react'
import { CACHE_SLOTS_MAX, LOG_BUFFER_MAX, LOG_BUFFER_MIN, clampCacheSlots, clampLogBuffer, type Settings } from '@shared/types'
import { useApp } from '@/store/app'
import { Toggle } from '@/components/ui'

const DAYS = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa']

export function SettingsView() {
  const saved = useApp((s) => s.settings)
  const global = useApp((s) => s.global)
  const [s, setS] = useState<Settings | null>(saved)
  useEffect(() => setS(saved), [saved])
  if (!s || !saved) return null

  const dirty = JSON.stringify(s) !== JSON.stringify(saved)
  const up = <K extends keyof Settings>(k: K, v: Settings[K]) => setS({ ...s, [k]: v })
  const upLog = <K extends keyof Settings['log']>(k: K, v: Settings['log'][K]) => setS({ ...s, log: { ...s.log, [k]: v } })
  const upSched = <K extends keyof Settings['schedule']>(k: K, v: Settings['schedule'][K]) => setS({ ...s, schedule: { ...s.schedule, [k]: v } })
  const save = async () => {
    await window.api.setSettings(s)
    useApp.getState().toast({ kind: 'success', text: 'Einstellungen gespeichert' })
  }

  const dir = (value: string, set: (v: string) => void) => (
    <div className="flex gap-1.5">
      <input className="input" value={value} onChange={(e) => set(e.target.value)} />
      <button
        className="btn shrink-0"
        onClick={async () => {
          const d = await window.api.chooseDirectory(value)
          if (d) set(d)
        }}
      >
        <FolderOpen size={14} />
      </button>
    </div>
  )

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-3 border-b border-white/10 px-6 py-3">
        <h1 className="text-lg font-semibold">Einstellungen</h1>
        <div className="ml-auto flex gap-2">
          <button className="btn" disabled={!dirty} onClick={() => setS(saved)}>
            Verwerfen
          </button>
          <button className="btn-primary" disabled={!dirty} onClick={save}>
            <Save size={14} /> Speichern
          </button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-6">
        <div className="mx-auto grid max-w-5xl grid-cols-2 gap-5">
          <Section title="Speicherorte">
            <Field label="Standard-Speicherort">{dir(s.downloadDir, (v) => up('downloadDir', v))}</Field>
            <Toggle checked={s.askSaveLocation} onChange={(v) => up('askSaveLocation', v)} label="Vor jedem Download nach Speicherort fragen" />
            <Toggle checked={s.moveOnComplete} onChange={(v) => up('moveOnComplete', v)} label="Fertige Downloads verschieben nach …" />
            {s.moveOnComplete && <Field label="Ordner für fertige Downloads">{dir(s.completedDir, (v) => up('completedDir', v))}</Field>}
            <Field label="Downloads pausieren, wenn auf dem Ziellaufwerk weniger frei ist als (MB, 0 = aus)">
              <NumInput value={s.minFreeSpaceMB} step={100} onChange={(v) => up('minFreeSpaceMB', Math.max(0, v))} />
            </Field>
            <p className="-mt-1 text-xs text-muted">Pausierte Downloads werden automatisch fortgesetzt, sobald wieder mehr als das Doppelte frei ist.</p>
          </Section>

          <Section title="Bandbreite">
            <Toggle
              checked={s.downloadOnly}
              onChange={(v) => up('downloadOnly', v)}
              label="Nur herunterladen (kein Upload, kein Seeden)"
              hint="Liefert keine Daten an andere Peers aus und pausiert Torrents, sobald sie fertig sind."
            />
            {s.downloadOnly && (
              <p className="-mt-1 rounded-md border border-warning/30 bg-warning/10 p-2 text-xs text-warning">
                Downloads können deutlich langsamer werden: Viele Peers bevorzugen Partner, die selbst etwas zurückgeben, private Tracker
                können das Konto sperren. Deine IP-Adresse bleibt trotzdem im Schwarm sichtbar (Tracker, DHT und die Peers, mit denen
                du verbunden bist), denn zum Herunterladen musst du dich verbinden.
              </p>
            )}
            <div className="grid grid-cols-2 gap-3">
              <Field label="Download-Limit (KiB/s, 0 = unbegrenzt)">
                <NumInput value={s.downloadLimit} onChange={(v) => up('downloadLimit', v)} />
              </Field>
              <Field label={s.downloadOnly ? 'Upload-Limit (wirkungslos, Upload gesperrt)' : 'Upload-Limit (KiB/s, 0 = unbegrenzt)'}>
                <NumInput value={s.uploadLimit} onChange={(v) => up('uploadLimit', v)} />
              </Field>
            </div>
            <Toggle checked={s.schedule.enabled} onChange={(v) => upSched('enabled', v)} label="Alternative Limits nach Zeitplan" hint="z. B. tagsüber drosseln, nachts volle Geschwindigkeit" />
            {s.schedule.enabled && (
              <div className="space-y-3 rounded-md border border-white/10 p-3">
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Von">
                    <input type="time" className="input" value={s.schedule.from} onChange={(e) => upSched('from', e.target.value)} />
                  </Field>
                  <Field label="Bis">
                    <input type="time" className="input" value={s.schedule.to} onChange={(e) => upSched('to', e.target.value)} />
                  </Field>
                  <Field label="Download (KiB/s)">
                    <NumInput value={s.schedule.downloadLimit} onChange={(v) => upSched('downloadLimit', v)} />
                  </Field>
                  <Field label="Upload (KiB/s)">
                    <NumInput value={s.schedule.uploadLimit} onChange={(v) => upSched('uploadLimit', v)} />
                  </Field>
                </div>
                <div className="flex gap-1">
                  {DAYS.map((d, i) => (
                    <button
                      key={d}
                      onClick={() => upSched('days', s.schedule.days.includes(i) ? s.schedule.days.filter((x) => x !== i) : [...s.schedule.days, i])}
                      className={`h-8 w-9 rounded-md border text-xs ${s.schedule.days.includes(i) ? 'border-accent/60 bg-accent/15' : 'border-white/10 text-muted'}`}
                    >
                      {d}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </Section>

          <Section title="Warteschlange & Seeding">
            <Field label="Max. gleichzeitige Downloads (0 = unbegrenzt)">
              <NumInput value={s.maxActiveDownloads} onChange={(v) => up('maxActiveDownloads', v)} />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Seeden bis Ratio (0 = aus)">
                <NumInput value={s.seedRatioLimit} step={0.1} onChange={(v) => up('seedRatioLimit', v)} />
              </Field>
              <Field label="Seeden max. Minuten (0 = aus)">
                <NumInput value={s.seedTimeLimit} onChange={(v) => up('seedTimeLimit', v)} />
              </Field>
            </div>
          </Section>

          <Section title="Netzwerk">
            <Field label={`Port für eingehende Verbindungen (0 = zufällig, aktuell ${global?.port ?? '–'})`}>
              <NumInput value={s.torrentPort} onChange={(v) => up('torrentPort', v)} />
            </Field>
            <Toggle checked={s.dht} onChange={(v) => up('dht', v)} label="DHT (trackerlose Peer-Suche)" />
            <Toggle checked={s.lsd} onChange={(v) => up('lsd', v)} label="Lokale Peer-Suche (LSD)" />
            <Toggle
              checked={s.utp}
              onChange={(v) => up('utp', v)}
              label="uTP"
              hint={global?.utpAvailable ? 'verfügbar' : 'Natives Modul utp-native ist nicht gebaut – es wird nur TCP verwendet'}
            />
            <Toggle checked={s.natUpnp} onChange={(v) => up('natUpnp', v)} label="Port-Weiterleitung per UPnP / NAT-PMP" />
            <Field label="Max. Verbindungen pro Torrent (10–500, Standard 100)">
              <NumInput value={s.maxConnsPerTorrent} step={10} onChange={(v) => up('maxConnsPerTorrent', Math.min(500, Math.max(10, v)))} />
            </Field>
            <Toggle
              checked={s.extraTrackersEnabled}
              onChange={(v) => up('extraTrackersEnabled', v)}
              label="Zusätzliche öffentliche Tracker verwenden"
              hint="Nur bei öffentlichen Torrents – private Torrents (z. B. von privaten Trackern) bleiben unberührt"
            />
            {s.extraTrackersEnabled && (
              <Field label="Zusätzliche Tracker (eine URL pro Zeile)">
                <textarea
                  className="input h-28 font-mono text-xs"
                  value={s.extraTrackers.join('\n')}
                  onChange={(e) => up('extraTrackers', e.target.value.split('\n'))}
                />
              </Field>
            )}
            <p className="text-xs text-muted">Netzwerkänderungen starten den Client neu, laufende Torrents werden mit gespeichertem Fortschritt fortgesetzt.</p>
          </Section>

          <Section title="Logging (Lese- und Schreibvorgänge)">
            <Toggle checked={s.log.disk} onChange={(v) => upLog('disk', v)} label="Jeden Lese- und Schreibvorgang auf der Platte loggen" />
            <Toggle checked={s.log.wire} onChange={(v) => upLog('wire', v)} label="BitTorrent-Protokoll pro Peer loggen" />
            <Toggle
              checked={s.log.wireBlocks}
              onChange={(v) => upLog('wireBlocks', v)}
              label="Auch request/piece/have pro Block"
              hint="Sehr viele Einträge (tausende pro Sekunde bei hoher Geschwindigkeit)"
            />
            <Toggle checked={s.log.dht} onChange={(v) => upLog('dht', v)} label="DHT-Ereignisse loggen" />
            <Field label={`RAM-Cache für gelesene Pieces (0–${CACHE_SLOTS_MAX}, 0 = jeder Lesevorgang geht auf die Platte)`}>
              <NumInput value={s.storeCacheSlots} onChange={(v) => up('storeCacheSlots', clampCacheSlots(v))} />
            </Field>
            <p className="-mt-1 text-xs text-muted">Mit Cache werden wiederholte Lesezugriffe aus dem RAM bedient und erscheinen nicht im Disk-Log.</p>
            <Field label={`Einträge im Speicher (Ringpuffer, ${LOG_BUFFER_MIN.toLocaleString('de-DE')}–${LOG_BUFFER_MAX.toLocaleString('de-DE')})`}>
              <NumInput value={s.log.bufferSize} step={500} onChange={(v) => upLog('bufferSize', clampLogBuffer(v))} />
            </Field>
            <p className="-mt-1 text-xs text-muted">Ältere Einträge stehen vollständig in der Logdatei.</p>
            <Toggle checked={s.log.toFile} onChange={(v) => upLog('toFile', v)} label="Alles zusätzlich als NDJSON-Datei mitschreiben" />
            {s.log.toFile && (
              <Field label="Logdateien aufbewahren (Tage)">
                <NumInput value={s.log.retainDays} onChange={(v) => upLog('retainDays', v)} />
              </Field>
            )}
          </Section>

          <Section title="Datenintegrität">
            <Toggle
              checked={s.verifyOnComplete}
              onChange={(v) => up('verifyOnComplete', v)}
              label="Nach Abschluss alle Daten noch einmal von der Platte prüfen"
              hint="Erkennt Schreibfehler der Platte; fehlerhafte Pieces werden automatisch neu geladen. Kostet einmal Lesezeit."
            />
          </Section>

          <Section title="Verhalten">
            <Toggle checked={s.notifyOnComplete} onChange={(v) => up('notifyOnComplete', v)} label="Benachrichtigung, wenn ein Download fertig ist" />
            <Toggle checked={s.soundOnComplete} onChange={(v) => up('soundOnComplete', v)} label="Ton abspielen, wenn ein Download fertig ist" />
            <Toggle checked={s.openFolderOnComplete} onChange={(v) => up('openFolderOnComplete', v)} label="Ordner öffnen, wenn ein Download fertig ist" />
            <Toggle checked={s.watchClipboard} onChange={(v) => up('watchClipboard', v)} label="Zwischenablage auf Magnet-Links überwachen" />
            <Toggle checked={s.minimizeToTray} onChange={(v) => up('minimizeToTray', v)} label="Beim Schließen in den Infobereich minimieren" />
            <Field label="Kategorien (mit Komma getrennt)">
              <input
                className="input"
                value={s.categories.join(', ')}
                onChange={(e) =>
                  up(
                    'categories',
                    e.target.value
                      .split(',')
                      .map((c) => c.trim())
                      .filter(Boolean)
                  )
                }
              />
            </Field>
            <div className="pt-1">
              <button
                className="btn"
                onClick={async () => {
                  const ok = await window.api.registerMagnetHandler()
                  useApp.getState().toast({ kind: ok ? 'success' : 'error', text: ok ? 'Torrentscope öffnet jetzt magnet:-Links' : 'Registrierung fehlgeschlagen' })
                }}
              >
                Als Standard-App für magnet:-Links festlegen
              </button>
              <p className="mt-1 text-xs text-muted">Ändert die Windows-Zuordnung für magnet:-Links.</p>
            </div>
          </Section>
        </div>
      </div>
    </div>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="card space-y-3 p-5">
      <h2 className="text-[13px] font-semibold tracking-wide text-muted uppercase">{title}</h2>
      {children}
    </div>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <label className="label">{label}</label>
      {children}
    </div>
  )
}

function NumInput({ value, onChange, step = 1 }: { value: number; onChange: (v: number) => void; step?: number }) {
  return <input type="number" min={0} step={step} className="input tnum" value={value} onChange={(e) => onChange(Math.max(0, Number(e.target.value) || 0))} />
}
