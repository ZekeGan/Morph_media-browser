// R-660: test client for src-tauri/core/src/settings, calling morph-core.exe directly through tests/support/core.ts.
import path from 'node:path'

import type { LocaleId } from '../../src/shared/locales'
import {
  defaultWorkspace,
  type WorkspaceCommand,
  type WorkspaceState,
} from '../../src/shared/workspace'

import { coreOperation } from './core'

type Program = 'localeEmulator' | 'flashPlayer' | 'videoPlayer'

export class WorkspaceStore {
  readonly file: string
  private store = ''
  private prefs = defaultWorkspace()
  private tail: Promise<unknown> = Promise.resolve()

  constructor(
    private root: string,
    private languages?: readonly string[]
  ) {
    this.file = path.join(root, 'workspace-ui.json')
  }

  async init() {
    const { store, state } = await coreOperation<{ store: string; state: WorkspaceState }>(
      'settingsOpen',
      { path: path.resolve(this.root), languages: this.languages }
    )
    this.store = store
    this.prefs = state.prefs
  }

  storeId() {
    return this.store
  }

  private ask(args: object) {
    const next = this.tail.then(async () => {
      const state = await coreOperation<WorkspaceState>('settings', { store: this.store, ...args })
      this.prefs = state.prefs
      return state
    })
    this.tail = next.catch(() => {})
    return next
  }

  use<T>(ids: string[], op: string, args: object): Promise<T> {
    const next = this.tail.then(() => coreOperation<T>(op, { store: this.store, ids, ...args }))
    this.tail = next.catch(() => {})
    return next
  }

  read(ids: string[]): Promise<WorkspaceState> {
    return this.ask({ do: 'read', ids })
  }

  async recordPlay(folder: string, started: number, ended: number) {
    await this.ask({ do: 'played', folder, started, ended })
  }

  setProgram(name: Program, file: string | undefined) {
    return this.ask({ do: 'program', name, file })
  }

  program(name: Program) {
    return this.prefs[name]
  }

  sourceLanguages(): LocaleId[] {
    return this.prefs.sourceLanguages?.length
      ? [...this.prefs.sourceLanguages]
      : [this.prefs.locale ?? 'zh-TW']
  }

  update(command: WorkspaceCommand, ids: string[]): Promise<WorkspaceState> {
    return this.ask({ do: 'update', ids, command: JSON.stringify(command) })
  }
}
