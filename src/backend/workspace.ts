// The settings of this computer: the sidebar, how each project was last shown, the chosen programs and play times. Rust
// keeps, checks and writes them (rust/core/src/settings, R-644); here are the copy the backend reads from and the order
// of the requests.
import path from 'node:path'

import type { LocaleId } from '../shared/locales'
import { defaultWorkspace, type WorkspaceCommand, type WorkspaceState } from '../shared/workspace'

import { coreOperation } from './core'

type Program = 'localeEmulator' | 'flashPlayer' | 'videoPlayer'

export class WorkspaceStore {
  readonly file: string
  // Names the open settings in Rust.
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

  // One after another, in the order they were asked for.
  private ask(args: object) {
    const next = this.tail.then(async () => {
      const state = await coreOperation<WorkspaceState>('settings', { store: this.store, ...args })
      this.prefs = state.prefs
      return state
    })
    this.tail = next.catch(() => {})
    return next
  }

  // The settings as a request of another part of Rust names them (backups).
  use<T>(ids: string[], op: string, args: object): Promise<T> {
    const next = this.tail.then(() => coreOperation<T>(op, { store: this.store, ids, ...args }))
    this.tail = next.catch(() => {})
    return next
  }

  read(ids: string[]): Promise<WorkspaceState> {
    return this.ask({ do: 'read', ids })
  }

  // R-308: one finished session of a game M:orph started (milliseconds since 1970).
  async recordPlay(folder: string, started: number, ended: number) {
    await this.ask({ do: 'played', folder, started, ended })
  }

  // Set from a file dialog of the backend (never from the window), or cleared.
  setProgram(name: Program, file: string | undefined) {
    return this.ask({ do: 'program', name, file })
  }

  program(name: Program) {
    return this.prefs[name]
  }

  // R-381: the order external sources are read in: the chosen list, or the interface language alone.
  sourceLanguages(): LocaleId[] {
    return this.prefs.sourceLanguages?.length
      ? [...this.prefs.sourceLanguages]
      : [this.prefs.locale ?? 'zh-TW']
  }

  update(command: WorkspaceCommand, ids: string[]): Promise<WorkspaceState> {
    return this.ask({ do: 'update', ids, command: JSON.stringify(command) })
  }
}
