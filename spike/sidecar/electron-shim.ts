// R-626 spike: stands in for the 'electron' module when electron/library-dispatch.ts runs in the Node
// sidecar (esbuild alias). Only what library-dispatch uses; everything goes through the Tauri host.
import { hostOperation } from './host'

export type BrowserWindow = object

interface OpenDialogOptions {
  defaultPath?: string
  properties?: string[]
  filters?: { name: string; extensions: string[] }[]
}

export const dialog = {
  async showOpenDialog(_window: unknown, options: OpenDialogOptions) {
    const path = await hostOperation<string | null>('choose', {
      directory: options.properties?.includes('openDirectory') ?? false,
      defaultPath: options.defaultPath,
      filters: options.filters,
    })
    return { canceled: !path, filePaths: path ? [path] : [] }
  },
  async showSaveDialog(_window: unknown, options: OpenDialogOptions) {
    const path = await hostOperation<string | null>('save', {
      defaultPath: options.defaultPath,
      filters: options.filters,
    })
    return { canceled: !path, filePath: path ?? undefined }
  },
}

export const clipboard = {
  writeText(text: string) {
    void hostOperation('clipboard', { text })
  },
}

export const shell = {
  async openPath(path: string) {
    return (await hostOperation<string>('openPath', { path })) ?? ''
  },
  showItemInFolder(path: string) {
    void hostOperation('reveal', { path })
  },
  async openExternal(url: string) {
    await hostOperation('openUrl', { url })
  },
}

export const app = {
  getVersion: () => process.env.MORPH_VERSION ?? '0.0.0-spike',
}
