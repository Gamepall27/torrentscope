// Kleine Oberflächen-Einstellungen (Ansicht, Sortierung, Panelhöhe …) in localStorage merken.

const PREFIX = 'torrentscope.'

export function loadPref<T>(key: string, fallback: T, valid?: (v: unknown) => boolean): T {
  try {
    const raw = localStorage.getItem(PREFIX + key)
    if (raw === null) return fallback
    const v = JSON.parse(raw) as unknown
    if (valid ? !valid(v) : typeof v !== typeof fallback) return fallback
    return v as T
  } catch {
    return fallback
  }
}

export function savePref(key: string, value: unknown): void {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value))
  } catch {
    /* Speicher voll oder gesperrt – nicht wichtig */
  }
}
