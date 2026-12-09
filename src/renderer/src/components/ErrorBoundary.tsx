import { Component, type ErrorInfo, type ReactNode } from 'react'
import { AlertTriangle, RotateCcw } from 'lucide-react'

interface Props {
  /** Name des Bereichs für Meldung und Log, z. B. „Dashboard“ */
  area: string
  children: ReactNode
  /** Wechselt dieser Wert (z. B. die Ansicht), wird der Fehlerzustand automatisch zurückgesetzt */
  resetKey?: unknown
  compact?: boolean
}

interface State {
  error: Error | null
  resetKey?: unknown
}

/** Meldet einen Fehler der Oberfläche an den Main-Prozess (Log) – wirft nie. */
export function reportUiError(msg: string, stack?: string): void {
  try {
    void window.api.reportError(msg, stack).catch(() => {})
  } catch {
    /* Bridge nicht verfügbar */
  }
}

/**
 * Fängt Renderfehler eines Bereichs ab, damit nicht die ganze Oberfläche weiß wird.
 * Die Downloads laufen davon unabhängig im Main-Prozess weiter.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, resetKey: this.props.resetKey }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error }
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    if (props.resetKey !== state.resetKey) return { error: null, resetKey: props.resetKey }
    return null
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    reportUiError(`Ansicht „${this.props.area}“ abgestürzt: ${error.message}`, `${error.stack ?? ''}\n${info.componentStack ?? ''}`)
  }

  render(): ReactNode {
    const { error } = this.state
    if (!error) return this.props.children
    return (
      <div className={`flex h-full items-center justify-center ${this.props.compact ? 'p-3' : 'p-8'}`}>
        <div className="card max-w-xl p-5">
          <div className="mb-2 flex items-center gap-2 text-[15px] font-medium">
            <AlertTriangle size={18} className="text-[#fbb315]" />
            {this.props.area}: Ansicht abgestürzt
          </div>
          <p className="mb-3 text-[13px] text-muted">
            Die Downloads laufen ungestört weiter. Der Fehler wurde ins Log geschrieben (Kategorie „App“).
          </p>
          <pre className="mb-4 max-h-40 overflow-auto rounded bg-black/40 p-2 text-xs text-[#f18a59]">{error.message}</pre>
          <button className="btn btn-primary" onClick={() => this.setState({ error: null })}>
            <RotateCcw size={14} /> Ansicht neu laden
          </button>
        </div>
      </div>
    )
  }
}

/** Unbehandelte Fehler im Renderer ins Log schreiben (einmal beim Start aufrufen). */
export function installGlobalErrorReporting(): void {
  let count = 0
  const limited = (fn: () => void) => {
    // Endlosschleifen von Fehlern nicht ins Log fluten
    if (++count > 50) return
    fn()
  }
  setInterval(() => (count = 0), 60_000)
  window.addEventListener('error', (e) =>
    limited(() => reportUiError(`Unbehandelter Fehler: ${e.message}`, (e.error as Error | undefined)?.stack ?? `${e.filename}:${e.lineno}`))
  )
  window.addEventListener('unhandledrejection', (e) =>
    limited(() => {
      const r = e.reason as Error | undefined
      reportUiError(`Unbehandelte Promise-Ablehnung: ${r?.message ?? String(e.reason)}`, r?.stack)
    })
  )
}
