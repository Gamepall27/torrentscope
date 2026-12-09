// @vitest-environment happy-dom
import { createElement } from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TorrentSnapshot } from '../../src/shared/types'
import { useApp } from '../../src/renderer/src/store/app'
import { RemoveDialog } from '../../src/renderer/src/views/TorrentsView'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const torrent = (infoHash: string, name: string) => ({ infoHash, name }) as TorrentSnapshot

describe('RemoveDialog', () => {
  let host: HTMLDivElement
  let root: Root
  const remove = vi.fn(async () => undefined)

  beforeEach(() => {
    ;(window as unknown as { api: unknown }).api = { remove }
    useApp.setState({ torrents: [torrent('aa', 'Erster'), torrent('bb', 'Zweiter')] })
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    remove.mockClear()
  })

  it('öffnet ohne Endlosschleife und entfernt die gewählten Torrents', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const onClose = vi.fn()
    act(() => root.render(createElement(RemoveDialog, { ids: ['bb'], onClose })))
    // Weitere Store-Updates (z. B. Snapshot-Takt) dürfen den Dialog nicht zum Absturz bringen
    act(() => useApp.setState({ torrents: [torrent('aa', 'Erster'), torrent('bb', 'Zweiter')] }))

    expect(host.textContent).toContain('Zweiter')
    expect(host.textContent).not.toContain('Erster')
    expect(errors).not.toHaveBeenCalled()
    errors.mockRestore()

    const button = [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Entfernen')!
    await act(async () => button.click())
    expect(remove).toHaveBeenCalledWith(['bb'], false)
    expect(onClose).toHaveBeenCalled()
  })
})
