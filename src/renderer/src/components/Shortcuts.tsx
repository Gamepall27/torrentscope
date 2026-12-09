import { useEffect } from 'react'
import { addSource, useApp, type View } from '@/store/app'
import { Modal } from '@/components/ui'

const VIEWS: View[] = ['torrents', 'dashboard', 'logs', 'create', 'settings']

export const SHORTCUTS: { keys: string; what: string }[] = [
  { keys: 'Strg + N', what: 'Torrent hinzufügen (Magnet-Link)' },
  { keys: 'Strg + O', what: '.torrent-Datei öffnen' },
  { keys: 'Strg + V', what: 'Magnet-Link aus der Zwischenablage hinzufügen' },
  { keys: 'Strg + F', what: 'Torrents durchsuchen' },
  { keys: 'Strg + 1 … 5', what: 'Torrents · Dashboard · Logs · Erstellen · Einstellungen' },
  { keys: 'Leertaste', what: 'Auswahl pausieren / fortsetzen' },
  { keys: 'Entf', what: 'Auswahl entfernen' },
  { keys: '↑ / ↓', what: 'Torrent wählen (mit Umschalt: Bereich)' },
  { keys: 'Strg + A', what: 'Alle Torrents der Ansicht auswählen' },
  { keys: 'F1 oder ?', what: 'Diese Übersicht' },
  { keys: 'Esc', what: 'Dialog schließen' }
]

function isTyping(e: KeyboardEvent): boolean {
  const el = e.target as HTMLElement | null
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)
}

/** Globale Tastenkürzel (einmal in App einhängen) */
export function useGlobalShortcuts(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const st = useApp.getState()
      const ctrl = e.ctrlKey || e.metaKey
      if (e.key === 'F1' || (e.key === '?' && !isTyping(e))) {
        e.preventDefault()
        useApp.setState({ shortcutsOpen: !st.shortcutsOpen })
        return
      }
      if (!ctrl || e.altKey) return
      const k = e.key.toLowerCase()
      if (k >= '1' && k <= '5') {
        e.preventDefault()
        useApp.setState({ view: VIEWS[Number(k) - 1] })
      } else if (k === 'n') {
        e.preventDefault()
        useApp.setState({ addDialog: { open: true, mode: 'magnet' } })
      } else if (k === 'o') {
        e.preventDefault()
        void (async () => {
          const files = await window.api.chooseTorrentFiles()
          if (!files.length) return
          await addSource({ type: 'file', value: files[0] })
          const s = useApp.getState().settings
          // weitere Dateien direkt mit dem Standard-Speicherort
          for (const f of files.slice(1)) if (s) await window.api.add({ source: { type: 'file', value: f }, savePath: s.downloadDir }).catch(() => undefined)
        })()
      } else if (k === 'f') {
        e.preventDefault()
        if (st.view !== 'torrents') useApp.setState({ view: 'torrents' })
        setTimeout(() => (document.getElementById('torrent-search') as HTMLInputElement | null)?.select(), 30)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}

export function ShortcutHelp() {
  const open = useApp((s) => s.shortcutsOpen)
  if (!open) return null
  const close = () => useApp.setState({ shortcutsOpen: false })
  return (
    <Modal title="Tastenkürzel" onClose={close} width={520}>
      <div className="grid grid-cols-[150px_1fr] gap-x-4 gap-y-2 text-[13px]">
        {SHORTCUTS.map((s) => (
          <div key={s.keys} className="contents">
            <kbd className="justify-self-start rounded border border-white/15 bg-white/5 px-1.5 py-0.5 font-mono text-xs">{s.keys}</kbd>
            <span className="text-muted">{s.what}</span>
          </div>
        ))}
      </div>
    </Modal>
  )
}
