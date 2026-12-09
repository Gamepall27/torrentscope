/**
 * Verdichtet eine Zeitreihe auf höchstens maxPoints Punkte. Pro Bucket wird für jede
 * Serie das Maximum genommen, damit kurze Spitzen sichtbar bleiben (Mittelwerte würden sie glätten).
 * Zeitstempel = letzter Punkt des Buckets.
 */
export function downsample<T extends { t: number }>(data: T[], keys: (keyof T)[], maxPoints: number): T[] {
  if (data.length <= maxPoints || maxPoints < 2) return data
  const size = Math.ceil(data.length / maxPoints)
  const out: T[] = []
  for (let start = 0; start < data.length; start += size) {
    const end = Math.min(data.length, start + size)
    const p = { ...data[end - 1] }
    for (const k of keys) {
      let max = -Infinity
      for (let i = start; i < end; i++) {
        const v = data[i][k] as unknown as number
        if (v > max) max = v
      }
      ;(p as Record<keyof T, unknown>)[k] = max
    }
    out.push(p)
  }
  return out
}
