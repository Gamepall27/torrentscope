import { useState } from 'react'
import { AlertCircle, HardDrive, RotateCcw, TriangleAlert } from 'lucide-react'
import type { TorrentSnapshot } from '@shared/types'
import { useApp } from '@/store/app'

/** Hinweisbalken in der Übersicht, wenn ein Torrent ein Problem hat – mit Ursache und Abhilfe */
export function ProblemBanner({ t }: { t: TorrentSnapshot }) {
  const [busy, setBusy] = useState(false)
  const problem = t.status === 'error' || t.status === 'retrying' || t.autoPaused
  if (!problem) return null
  const critical = t.status === 'error'
  const text = t.statusText ?? t.error ?? 'Unbekanntes Problem'
  const hint = t.autoPaused
    ? 'Der Download setzt automatisch fort, sobald wieder genug Platz frei ist. Grenze in den Einstellungen unter „Speicherorte“.'
    : /Speicherort nicht verfügbar/.test(text)
      ? 'Laufwerk anschließen oder den Speicherort verschieben – der Download startet dann automatisch.'
      : t.status === 'retrying'
        ? 'Torrentscope versucht es automatisch erneut. Du kannst den Versuch auch sofort starten.'
        : 'Automatische Versuche sind aufgebraucht oder der Fehler ist dauerhaft. Details stehen im Tab „Ereignisse“.'
  const retry = async () => {
    setBusy(true)
    try {
      await window.api.retryNow([t.infoHash])
    } catch (e) {
      useApp.getState().toast({ kind: 'error', text: (e as Error).message })
    } finally {
      setTimeout(() => setBusy(false), 1500)
    }
  }
  const Icon = t.autoPaused ? HardDrive : critical ? AlertCircle : TriangleAlert
  return (
    <div
      className={`col-span-3 flex items-start gap-3 rounded-lg border px-3 py-2.5 ${critical ? 'border-critical/50 bg-critical/10' : 'border-warning/40 bg-warning/10'}`}
      role="alert"
    >
      <Icon size={18} className={`mt-0.5 shrink-0 ${critical ? 'text-critical' : 'text-warning'}`} />
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium break-words">{text}</div>
        <div className="mt-0.5 text-xs text-muted">{hint}</div>
      </div>
      <button className="btn shrink-0" disabled={busy} onClick={retry}>
        <RotateCcw size={14} /> Jetzt erneut versuchen
      </button>
    </div>
  )
}
