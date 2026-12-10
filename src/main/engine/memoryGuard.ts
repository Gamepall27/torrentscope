// Schutz vor Abstürzen durch Speichermangel.
// Reine Logik ohne Electron-Abhängigkeit, damit sie per vitest testbar ist.

const MiB = 1024 * 1024

/** Ab so vielen noch nicht geschriebenen Bytes wird der Download gedrosselt */
export const BACKLOG_HIGH = 256 * MiB
/** Unter diesem Rückstau wird die Drossel wieder gelöst */
export const BACKLOG_LOW = 128 * MiB
/** Download-Rate (Byte/s), solange die Platte nicht hinterherkommt oder der Speicher knapp ist */
export const PRESSURE_RATE = 512 * 1024

/**
 * Zählt die Bytes fertiger Pieces, die WebTorrent bereits im RAM hält, die aber noch nicht
 * auf der Platte sind. WebTorrent lädt ohne Rücksicht auf die Schreibgeschwindigkeit weiter –
 * bei einer langsamen Platte (Virenscanner, USB, HDD) wächst dieser Rückstau sonst ohne Grenze.
 * Über `high` meldet `onChange(true)`, unter `low` wieder `onChange(false)`.
 */
export class WriteBacklog {
  bytes = 0
  active = false
  onChange?: (active: boolean, bytes: number) => void

  constructor(
    private high = BACKLOG_HIGH,
    private low = BACKLOG_LOW
  ) {}

  add(n: number): void {
    this.bytes += n
    if (!this.active && this.bytes >= this.high) this.set(true)
  }

  done(n: number): void {
    this.bytes = Math.max(0, this.bytes - n)
    if (this.active && this.bytes <= this.low) this.set(false)
  }

  private set(active: boolean): void {
    this.active = active
    try {
      this.onChange?.(active, this.bytes)
    } catch {
      /* Meldung darf den Datenfluss nie blockieren */
    }
  }
}

export interface MemorySample {
  /** Belegter JS-Heap (v8.getHeapStatistics().used_heap_size) */
  heapUsed: number
  /** Heap-Grenze, bei der der Prozess abstürzt (heap_size_limit) */
  heapLimit: number
  /** Freier Arbeitsspeicher des Systems (os.freemem()) */
  freeMem: number
  /** Gesamter Arbeitsspeicher des Systems (os.totalmem()) */
  totalMem: number
}

/** Heap-Anteil, ab dem gebremst wird, und der, unter den er wieder fallen muss */
export const HEAP_HIGH = 0.8
export const HEAP_LOW = 0.7

/** Mindestens so viel freier System-RAM, sonst wird gebremst (höchstens 5 % des RAMs) */
export function minFreeMem(totalMem: number): number {
  return Math.min(512 * MiB, totalMem * 0.05)
}

/**
 * Speicherdruck mit Hysterese: `wasUnder` ist der bisherige Zustand. So schaltet die
 * Drossel nicht jede Sekunde an und aus, wenn der Wert genau an der Grenze liegt.
 */
export function underPressure(m: MemorySample, wasUnder: boolean): boolean {
  const heap = m.heapLimit > 0 ? m.heapUsed / m.heapLimit : 0
  const minFree = minFreeMem(m.totalMem)
  if (wasUnder) return heap > HEAP_LOW || (m.totalMem > 0 && m.freeMem < minFree * 2)
  return heap > HEAP_HIGH || (m.totalMem > 0 && m.freeMem < minFree)
}

/** Download-Rate nach Drossel: -1 = unbegrenzt */
export function effectiveDownRate(userRate: number, throttled: boolean): number {
  if (!throttled) return userRate
  return userRate < 0 ? PRESSURE_RATE : Math.min(userRate, PRESSURE_RATE)
}
