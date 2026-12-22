// R-660: test client for src-tauri/core/src/library, calling morph-core.exe directly through tests/support/core.ts.
import path from 'node:path'

import type { GameAvailability, GameExtras as GameExtrasInfo } from '../../src/shared/explorer'
import type {
  CleanupPreview,
  CleanupResult,
  FieldDeletionPreview,
  FieldUnifyPreview,
  FolderRow,
  FullRemovalPreview,
  LinkedProject,
  Project,
  ProjectInput,
  ProjectRemovalPreview,
  ScanProgress,
  Snapshot,
} from '../../src/shared/model'

import { coreError, coreOperation } from './core'

export interface ProjectExportResult {
  dir: string
  files: number
  skipped: number
}

export interface ProjectImportPreview {
  token: string
  bundle: string
  projectName: string
  root: string
  folders: number
  files: number
  added: number
  same: number
  conflicts: number
  missingFolders: number
  protectedSkipped: number
  fromVersion: number
  warnings: string[]
  blocker?: string
}

export interface ProjectImportResult {
  written: number
  kept: number
  backup?: string
  projectName: string
}

interface StateChange {
  version: number
  from: number | null
  projects: ([number, number] | { project: LinkedProject })[]
  structure: ([number, number] | { row: FolderRow; listed: boolean })[]
  problems?: string[]
  progress: ScanProgress
}

export interface GamePrograms {
  localeEmulator?: string
  flashPlayer?: string | boolean
}

export type Launch =
  { external: string } | { open: string } | { launch: string; args: string[]; played?: string }

interface Answer<T> {
  value?: T
  failed?: { error: string; system: boolean; gone: boolean }
  state?: StateChange
  generation?: number
}

export class Library {
  state: Snapshot = {
    projects: [],
    rows: [],
    problems: [],
    progress: { visited: 0, created: 0, errors: 0, active: false, cancelled: false },
  }

  recovered: string[] = []

  private store?: Promise<string>
  private version?: number
  private listed: boolean[] = []
  private turn = 0
  private generation = 0
  private tail: Promise<unknown> = Promise.resolve()

  constructor(
    readonly userData: string,
    readonly progress: (p: ScanProgress) => void = () => {},
    readonly hide = true
  ) {}

  run<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.tail.then(operation)
    this.tail = next.catch(() => {})
    return next
  }

  snapshot() {
    return { ...structuredClone(this.state), generation: ++this.generation }
  }

  opened(): Promise<string> {
    this.store ??= coreOperation<string>('libraryOpen', {
      path: path.resolve(this.userData),
      hide: this.hide,
    })
    return this.store
  }

  private async ask<T>(what: string, args: object = {}): Promise<T> {
    const turn = what === 'cancel' ? this.turn : ++this.turn
    const store = await this.opened()
    const answer = await coreOperation<Answer<T>>(
      'library',
      { store, do: what, turn, since: this.version, ...args },
      (progress: ScanProgress) => this.progress(progress)
    )
    if (typeof answer.generation === 'number') {
      this.generation = Math.max(this.generation, answer.generation)
    }
    if (answer.state) await this.follow(answer.state)
    if (answer.failed) throw coreError(answer.failed)
    return answer.value as T
  }

  async sync() {
    await this.ask('state')
  }

  private async follow(change: StateChange): Promise<void> {
    if (this.version !== undefined && change.version <= this.version) return
    if (change.from !== null && change.from !== this.version) {
      return this.ask('state', { since: undefined })
    }
    const { projects, structure = [] } = this.state
    const rows: FolderRow[] = []
    const listed: boolean[] = []
    for (const part of change.structure) {
      if (Array.isArray(part)) {
        for (let at = part[0]; at < part[1]; at++) {
          rows.push(structure[at])
          listed.push(this.listed[at])
        }
      } else {
        rows.push(part.row)
        listed.push(part.listed)
      }
    }
    this.state = {
      projects: change.projects.flatMap((part) =>
        Array.isArray(part) ? projects.slice(...part) : [part.project]
      ),
      rows: rows.filter((_, at) => listed[at]),
      structure: rows,
      problems: change.problems ?? this.state.problems,
      progress: change.progress,
    }
    this.listed = listed
    this.version = change.version
  }

  private async change(what: string, args: object = {}) {
    await this.ask(what, args)
    return this.snapshot()
  }

  cancelScan() {
    void this.ask('cancel').catch(() => {})
  }

  end() {
    void this.ask('end').catch(() => {})
  }

  async init() {
    this.recovered = await this.ask<string[]>('start')
    return this.snapshot()
  }

  scan() {
    return this.change('scan')
  }

  // Coming back to the window: only when something changed on the disk.
  rescan() {
    return this.change('scan', { onlyChanged: true })
  }

  visit(rowId: string) {
    return this.change('visit', { rowId })
  }

  refreshRecord(rowId: string) {
    return this.change('refresh', { rowId })
  }

  private row(rowId: string) {
    const row = (this.state.structure ?? this.state.rows).find((row) => row.rowId === rowId)
    if (!row) throw new Error('資料已更新，請重新選取')
    return row
  }

  async checkedRow(rowId: string, writable = false) {
    await this.ask('checkRow', { rowId, writable })
    return this.row(rowId)
  }

  async readableRow(rowId: string) {
    await this.ask('readableRow', { rowId })
    return this.row(rowId)
  }

  asset(rowId: string, assetId: string) {
    return this.ask<{ file: string; mediaType: string }>('asset', { rowId, assetId })
  }

  create(root: string, input: ProjectInput) {
    return this.change('create', { root: path.resolve(root), input: JSON.stringify(input) })
  }

  projectsAt(root: string) {
    return this.ask<{ projectId: string; name: string; linked: boolean }[]>('projectsAt', {
      root: path.resolve(root),
    })
  }

  link(root: string) {
    return this.change('link', { root: path.resolve(root) })
  }

  unlink(projectId: string) {
    return this.change('unlink', { projectId })
  }

  saveProject(project: Project) {
    return this.change('saveProject', { project: JSON.stringify(project) })
  }

  saveValues(rowId: string, revision: number, values: Record<string, string>) {
    return this.change('saveValues', { rowId, revision, values: JSON.stringify(values) })
  }

  edit(rowId: string, revision: number, request: object, file = '') {
    return this.change('edit', { rowId, revision, request: JSON.stringify(request), file })
  }

  editNow(rowId: string, request: object, file = '') {
    return this.change('editNow', { rowId, request: JSON.stringify(request), file })
  }

  importSource(rowId: string, revision: number, request: object) {
    return this.change('importSource', { rowId, revision, request: JSON.stringify(request) })
  }

  importPicture(rowId: string, revision: number, request: object) {
    return this.change('importPicture', { rowId, revision, request: JSON.stringify(request) })
  }

  deleteImage(rowId: string, revision: number, assetId: unknown) {
    return this.change('deleteImage', { rowId, revision, assetId: JSON.stringify(assetId ?? null) })
  }

  importSubtitle(rowId: string, file: string, checked: string) {
    return this.ask<string>('importSubtitle', { rowId, file, checked })
  }

  editMany(request: object) {
    return this.ask<{ saved: number; failed: [string, string][] }>('editMany', {
      request: JSON.stringify(request),
    })
  }

  pick(rowId: string, revision: number, request: object, chosen: string[]) {
    return this.ask<{ choose: 'exe' | 'game' | 'folder' | 'file'; at: string } | null>('pick', {
      rowId,
      revision,
      request: JSON.stringify(request),
      chosen: JSON.stringify(chosen),
    })
  }

  addSuggestion(rowId: string, revision: number, name: unknown) {
    return this.change('addSuggestion', { rowId, revision, name: JSON.stringify(name ?? null) })
  }

  launch(rowId: string, templateId: unknown, programs: GamePrograms) {
    return this.ask<Launch>('launch', { rowId, templateId: String(templateId), ...programs })
  }

  extra(rowId: string, extra: unknown, steamReady: boolean, home: string) {
    return this.ask<Launch>('extra', { rowId, extra: String(extra), steamReady, home })
  }

  extras(rowId: string, programs: GamePrograms & { steamReady: boolean }, home: string) {
    return this.ask<GameExtrasInfo>('extras', { rowId, ...programs, home })
  }

  availability(rowIds: unknown, steamReady: boolean, home: string) {
    return this.ask<Record<string, GameAvailability>>('availability', {
      rowIds: JSON.stringify(Array.isArray(rowIds) ? rowIds : []),
      steamReady,
      home,
    })
  }

  shortcuts(rowId: string) {
    return this.ask<string[]>('shortcuts', { rowId })
  }

  addImage(rowId: string, revision: number, source: string, cellId?: string) {
    return this.change('addImage', { rowId, revision, source: path.resolve(source), cellId })
  }

  resume(rowId: string) {
    return this.change('resume', { rowId })
  }

  copyIdentity(rowId: string) {
    return this.change('copyIdentity', { rowId })
  }

  restore(rowId: string) {
    return this.change('restore', { rowId })
  }

  restoreProject(projectId: string) {
    return this.change('restoreProject', { projectId })
  }

  previewCleanup(rowId?: string, scope: CleanupPreview['scope'] = 'folder') {
    return this.ask<CleanupPreview>('cleanupPreview', { rowId, scope })
  }

  cleanup(token: string, restart: boolean) {
    return this.ask<CleanupResult>('cleanup', { token, restart })
  }

  previewRemoveProject(projectId: string) {
    return this.ask<ProjectRemovalPreview>('removalPreview', { projectId })
  }

  removeProject(token: string) {
    return this.ask<CleanupResult>('removal', { token })
  }

  previewFullRemoval(projectId: string) {
    return this.ask<FullRemovalPreview>('fullRemovalPreview', { projectId })
  }

  fullRemoveProject(token: string) {
    return this.ask<CleanupResult>('fullRemoval', { token })
  }

  previewDeleteField(projectId: string, attributeId: string) {
    return this.ask<FieldDeletionPreview>('fieldRemovalPreview', { projectId, attributeId })
  }

  deleteField(token: string) {
    return this.ask<string>('fieldRemoval', { token })
  }

  previewUnifyField(projectId: string, attributeId: string) {
    return this.ask<FieldUnifyPreview>('fieldDatesPreview', { projectId, attributeId })
  }

  unifyField(token: string) {
    return this.ask<string>('fieldDates', { token })
  }

  exportProject(projectId: string, dest: string, appVersion: string) {
    return this.ask<ProjectExportResult>('export', {
      projectId,
      to: path.resolve(dest),
      appVersion,
    })
  }

  previewProjectImport(bundle: string, root: string) {
    return this.ask<ProjectImportPreview>('importPreview', {
      from: path.resolve(bundle),
      root: path.resolve(root),
    })
  }

  applyProjectImport(token: string, overwrite: boolean) {
    return this.ask<ProjectImportResult>('import', { token, overwrite })
  }
}
