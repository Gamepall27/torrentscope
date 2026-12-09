import { useMemo, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, File, Folder } from 'lucide-react'
import type { FilePriority } from '@shared/types'
import { bytes, pct } from '@/lib/format'
import { ProgressBar } from './ui'

export interface TreeFile {
  index: number
  path: string
  length: number
  priority: FilePriority
  progress?: number
}

interface Node {
  name: string
  key: string
  children: Map<string, Node>
  file?: TreeFile
  indices: number[]
  size: number
  done: number
}

const PRIO_LABEL: Record<FilePriority, string> = { 0: 'Überspringen', 1: 'Niedrig', 2: 'Normal', 3: 'Hoch' }

function build(files: TreeFile[]): Node {
  const root: Node = { name: '', key: '', children: new Map(), indices: [], size: 0, done: 0 }
  for (const f of files) {
    const parts = f.path.split(/[\\/]/)
    let node = root
    node.indices.push(f.index)
    node.size += f.length
    node.done += (f.progress ?? 0) * f.length
    parts.forEach((part, i) => {
      const key = parts.slice(0, i + 1).join('/')
      let child = node.children.get(part)
      if (!child) {
        child = { name: part, key, children: new Map(), indices: [], size: 0, done: 0 }
        node.children.set(part, child)
      }
      child.indices.push(f.index)
      child.size += f.length
      child.done += (f.progress ?? 0) * f.length
      if (i === parts.length - 1) child.file = f
      node = child
    })
  }
  return root
}

export function FileTree({
  files,
  onPriority,
  showProgress,
  actions,
  filter = ''
}: {
  files: TreeFile[]
  onPriority: (indices: number[], p: FilePriority) => void
  showProgress?: boolean
  actions?: (f: TreeFile) => ReactNode
  filter?: string
}) {
  const visible = useMemo(() => {
    const q = filter.toLowerCase()
    return q ? files.filter((f) => f.path.toLowerCase().includes(q)) : files
  }, [files, filter])
  const root = useMemo(() => build(visible), [visible])
  const byIndex = useMemo(() => new Map(files.map((f) => [f.index, f])), [files])
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())

  // Bei nur einem Wurzelordner diesen direkt aufklappen
  const rows: { node: Node; depth: number }[] = []
  const walk = (node: Node, depth: number) => {
    const kids = [...node.children.values()].sort((a, b) => Number(!!a.file) - Number(!!b.file) || a.name.localeCompare(b.name, 'de'))
    for (const k of kids) {
      rows.push({ node: k, depth })
      if (!k.file && !collapsed.has(k.key)) walk(k, depth + 1)
    }
  }
  walk(root, 0)

  const prioOf = (n: Node): FilePriority | -1 => {
    const ps = new Set(n.indices.map((i) => byIndex.get(i)?.priority ?? 2))
    return ps.size === 1 ? ([...ps][0] as FilePriority) : -1
  }

  return (
    <div className="text-[13px]">
      <div className="grid gap-3 border-b border-white/10 px-2 py-1 text-[11px] font-medium text-muted" style={{ gridTemplateColumns: grid(showProgress, !!actions) }}>
        <span>Name</span>
        <span className="text-right">Größe</span>
        {showProgress && <span>Fortschritt</span>}
        <span>Priorität</span>
        {actions && <span />}
      </div>
      {rows.map(({ node, depth }) => {
        const prio = prioOf(node)
        const checked = prio !== 0
        const indeterminate = prio === -1
        return (
          <div
            key={node.key}
            className="grid items-center gap-3 rounded px-2 py-1 hover:bg-white/5"
            style={{ gridTemplateColumns: grid(showProgress, !!actions) }}
          >
            <div className="flex min-w-0 items-center gap-1.5" style={{ paddingLeft: depth * 16 }}>
              {node.file ? (
                <span className="w-4" />
              ) : (
                <button
                  className="text-muted hover:text-ink"
                  onClick={() => {
                    const n = new Set(collapsed)
                    if (n.has(node.key)) n.delete(node.key)
                    else n.add(node.key)
                    setCollapsed(n)
                  }}
                >
                  {collapsed.has(node.key) ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                </button>
              )}
              <input
                type="checkbox"
                className="accent-[#338ced]"
                checked={checked}
                ref={(el) => {
                  if (el) el.indeterminate = indeterminate
                }}
                onChange={() => onPriority(node.indices, checked && !indeterminate ? 0 : 2)}
              />
              {node.file ? <File size={14} className="shrink-0 text-muted" /> : <Folder size={14} className="shrink-0 text-[#d28e05]" />}
              <span className={`truncate ${prio === 0 ? 'text-muted line-through' : ''}`} title={node.key}>
                {node.name}
              </span>
            </div>
            <span className="tnum text-right text-muted">{bytes(node.size)}</span>
            {showProgress && (
              <div className="flex items-center gap-2">
                <ProgressBar value={node.size ? node.done / node.size : 1} color={node.done >= node.size ? '#0aac23' : '#338ced'} />
                <span className="tnum w-14 shrink-0 text-right text-xs text-muted">{pct(node.size ? node.done / node.size : 1)}</span>
              </div>
            )}
            <select
              className="input py-0.5 text-xs"
              value={prio}
              onChange={(e) => onPriority(node.indices, Number(e.target.value) as FilePriority)}
            >
              {prio === -1 && <option value={-1}>Gemischt</option>}
              {([3, 2, 1, 0] as FilePriority[]).map((p) => (
                <option key={p} value={p}>
                  {PRIO_LABEL[p]}
                </option>
              ))}
            </select>
            {actions && <div className="flex justify-end gap-1">{node.file ? actions(node.file) : null}</div>}
          </div>
        )
      })}
    </div>
  )
}

function grid(progress?: boolean, actions?: boolean): string {
  return ['minmax(0,1fr)', '90px', progress ? '180px' : '', '120px', actions ? '96px' : ''].filter(Boolean).join(' ')
}
