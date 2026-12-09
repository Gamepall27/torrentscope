import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { InvokeApi, InvokeChannel, PreloadApi } from '../shared/api'
import type { MainEventName, MainEvents } from '../shared/types'

const channels: InvokeChannel[] = [
  'getInitialState', 'inspect', 'add', 'pause', 'resume', 'pauseAll', 'resumeAll', 'remove', 'recheck',
  'move', 'setFilePriorities', 'setSequential', 'setCategory', 'setTags', 'queueMove', 'getDetail',
  'getHistory', 'getLogs', 'clearLogs', 'exportLogs', 'openLogFolder', 'openPath', 'showInFolder',
  'chooseDirectory', 'chooseTorrentFiles', 'chooseFileOrFolder', 'chooseSaveTorrent', 'diskSpace',
  'getSettings', 'setSettings', 'createTorrent', 'previewUrl', 'copyText', 'reportError', 'registerMagnetHandler', 'addPeer', 'retryNow',
  'resetCountryStats'
]

const invokers = Object.fromEntries(
  channels.map((ch) => [ch, (...args: unknown[]) => ipcRenderer.invoke(ch, ...args)])
) as unknown as InvokeApi

const api: PreloadApi = {
  ...invokers,
  on<K extends MainEventName>(event: K, cb: (payload: MainEvents[K]) => void) {
    const listener = (_e: unknown, payload: MainEvents[K]) => cb(payload)
    ipcRenderer.on(`evt:${event}`, listener)
    return () => ipcRenderer.removeListener(`evt:${event}`, listener)
  },
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  platform: process.platform
}

contextBridge.exposeInMainWorld('api', api)
