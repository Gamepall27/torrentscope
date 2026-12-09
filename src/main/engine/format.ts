export function fmtBytes(n: number): string {
  if (!Number.isFinite(n)) return '–'
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  let i = 0
  while (Math.abs(n) >= 1024 && i < units.length - 1) {
    n /= 1024
    i++
  }
  return `${n.toFixed(i === 0 ? 0 : n < 10 ? 2 : 1)} ${units[i]}`
}

/** Prüft, ob die aktuelle Uhrzeit im Zeitfenster [from, to) liegt (auch über Mitternacht). */
export function inTimeWindow(date: Date, from: string, to: string, days: number[]): boolean {
  const toMin = (s: string) => {
    const [h, m] = s.split(':').map(Number)
    return (h || 0) * 60 + (m || 0)
  }
  const cur = date.getHours() * 60 + date.getMinutes()
  const f = toMin(from)
  const t = toMin(to)
  const day = date.getDay()
  if (f === t) return days.includes(day)
  if (f < t) return days.includes(day) && cur >= f && cur < t
  // über Mitternacht: Startetag zählt für den Abschnitt vor Mitternacht
  if (cur >= f) return days.includes(day)
  return cur < t && days.includes((day + 6) % 7)
}
