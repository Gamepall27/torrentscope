import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { Persistence, defaultSettings } from '../src/main/persistence'

const root = mkdtempSync(join(tmpdir(), 'tscope-persist-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const rec = (ih: string) => ({
  infoHash: ih,
  name: 'Test',
  magnetURI: `magnet:?xt=urn:btih:${ih}`,
  path: 'C:\\dl',
  addedAt: 1,
  category: '',
  tags: [],
  sequential: false,
  userPaused: false,
  queued: false,
  queuePos: 1,
  uploadedTotal: 0,
  downloadedTotal: 0
})
const totals = { downloaded: 5, uploaded: 0, day: '', todayDownloaded: 0, todayUploaded: 0 }

describe('Persistence', () => {
  it('lädt die Sicherung, wenn session.json beschädigt ist', () => {
    const dir = join(root, 'a')
    const p = new Persistence(dir)
    const notes: string[] = []
    p.onNote = (_l, m) => notes.push(m)
    p.saveSession([rec('a'.repeat(40)) as never], totals)
    p.saveSession([rec('a'.repeat(40)) as never, rec('b'.repeat(40)) as never], totals)
    // Absturz mitten im Schreiben simulieren
    writeFileSync(p.sessionFile, '{"torrents": [ {"infoHash": "aaa')
    const s = new Persistence(dir)
    s.onNote = (_l, m) => notes.push(m)
    const loaded = s.loadSession()
    expect(loaded.torrents.map((t) => t.infoHash)).toEqual(['a'.repeat(40)])
    expect(notes.some((n) => n.includes('Sicherung'))).toBe(true)
  })

  it('verwirft ungültige Einträge und Duplikate', () => {
    const dir = join(root, 'b')
    const p = new Persistence(dir)
    writeFileSync(
      p.sessionFile,
      JSON.stringify({ torrents: [rec('c'.repeat(40)), { name: 'kaputt' }, rec('c'.repeat(40)), null], totals })
    )
    expect(p.loadSession().torrents.length).toBe(1)
  })

  it('übernimmt nur Einstellungen mit passendem Typ', () => {
    const dir = join(root, 'c')
    const p = new Persistence(dir)
    writeFileSync(p.settingsFile, JSON.stringify({ torrentPort: 'abc', maxActiveDownloads: 7, log: { bufferSize: null } }))
    const s = p.loadSettings(defaultSettings('C:\\dl'))
    expect(s.torrentPort).toBe(0)
    expect(s.maxActiveDownloads).toBe(7)
    expect(s.log.bufferSize).toBe(200_000)
  })

  it('erkennt ein unsauberes Ende', () => {
    const dir = join(root, 'd')
    const p = new Persistence(dir)
    expect(p.markRunning()).toBe(false)
    expect(new Persistence(dir).markRunning()).toBe(true)
    p.markStopped()
    expect(p.markRunning()).toBe(false)
  })

  it('wirft beim Speichern nie (Datenverzeichnis nicht beschreibbar)', () => {
    const dir = join(root, 'e')
    const p = new Persistence(dir)
    const notes: string[] = []
    p.onNote = (_l, m) => notes.push(m)
    // Datenverzeichnis durch eine Datei ersetzen → jedes Schreiben muss scheitern, darf aber nicht werfen
    rmSync(dir, { recursive: true, force: true })
    writeFileSync(dir, 'keine Ordner')
    expect(p.saveSession([], totals)).toBe(false)
    expect(p.saveSettings(defaultSettings('C:\\dl'))).toBe(false)
    expect(notes.some((n) => n.includes('nicht gespeichert'))).toBe(true)
    expect(readFileSync(dir, 'utf8')).toBe('keine Ordner')
  })
})
