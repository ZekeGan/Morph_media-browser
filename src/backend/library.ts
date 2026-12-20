// R-645: the collection itself is in rust/core/src/library: the linked projects, their folders' records and every change
// of them. Here are the requests, one change after the other, and the copy of the state that the rest of the backend and
// the window read.
import path from 'node:path'

import type { GameAvailability, GameExtras as GameExtrasInfo } from '../shared/explorer'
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
} from '../shared/model'
import type { ProjectExportResult, ProjectImportPreview } from '../shared/project-export'

import { coreError, coreOperation } from './core'

export interface ProjectImportResult {
  written: number
  kept: number
  backup?: string
  projectName: string
}

// What is new since the version `from` (all of it when there is none): a pair of numbers stands for that part of the
// copy's list.
interface StateChange {
  version: number
  from: number | null
  projects: ([number, number] | { project: LinkedProject })[]
  structure: ([number, number] | { row: FolderRow; listed: boolean })[]
  problems?: string[]
  progress: ScanProgress
}

// The programs from the app settings that game buttons use (R-309 Locale Emulator, R-320 the Flash player).
export interface GamePrograms {
  localeEmulator?: string
  flashPlayer?: string | boolean
}

// What a game button opens or starts: an address, a file or folder, or a program (played: the folder whose play time it
// counts).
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

  // What the start put back after a change that was cut off, for the user to read once.
  recovered: string[] = []

  private store?: Promise<string>
  private version?: number
  // For each folder of the structure: whether it is one of `rows`.
  private listed: boolean[] = []
  private turn = 0
  private generation = 0
  private tail: Promise<unknown> = Promise.resolve()

  constructor(
    readonly userData: string,
    readonly progress: (p: ScanProgress) => void = () => {},
    readonly hide = true
  ) {}

  // A single queue owns every mutation. cancelScan intentionally bypasses it.
  run<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.tail.then(operation)
    this.tail = next.catch(() => {})
    return next
  }

  snapshot() {
    return { ...structuredClone(this.state), generation: ++this.generation }
  }

  // The name the collection was opened by.
  opened(): Promise<string> {
    this.store ??= coreOperation<string>('libraryOpen', {
      path: path.resolve(this.userData),
      hide: this.hide,
    })
    return this.store
  }

  private async ask<T>(what: string, args: object = {}): Promise<T> {
    // Counted before anything is waited for: a request to stop only reaches the scans asked for before it.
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
      // Another answer came first.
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

  // The window is gone: no scan starts any more.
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

  // Looks into one folder; nothing is written.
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

  // The folder's place and record are checked on the disk again; `writable`: its record is about to be changed.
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

  // Projects whose definitions are already in this folder, so that they can be brought back.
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

  // R-646: a change of one folder's record that the window asked for, checked and written by
  // rust/core/src/library/edits.rs. `file`: the name of the file it is about, from the folder's file list.
  edit(rowId: string, revision: number, request: object, file = '') {
    return this.change('edit', { rowId, revision, request: JSON.stringify(request), file })
  }

  // A reading place, saved onto the record as it is now (R-648).
  editNow(rowId: string, request: object, file = '') {
    return this.change('editNow', { rowId, request: JSON.stringify(request), file })
  }

  // R-646: a website's values and pictures (a held preview's token), or a picture from an address, into a folder's
  // record; a picture taken away; a subtitle file copied in (answers its id).
  importSource(rowId: string, revision: number, request: object) {
    return this.change('importSource', { rowId, revision, request: JSON.stringify(request) })
  }

  importPicture(rowId: string, revision: number, request: object) {
    return this.change('importPicture', { rowId, revision, request: JSON.stringify(request) })
  }

  deleteImage(rowId: string, revision: number, assetId: unknown) {
    return this.change('deleteImage', { rowId, revision, assetId: JSON.stringify(assetId ?? null) })
  }

  // `checked`: the SHA-256 of the bytes read and checked as a subtitle; Rust copies only those.
  importSubtitle(rowId: string, file: string, checked: string) {
    return this.ask<string>('importSubtitle', { rowId, file, checked })
  }

  // The same change of many folders: how many were saved, and for each that was not, its id and why.
  editMany(request: object) {
    return this.ask<{ saved: number; failed: [string, string][] }>('editMany', {
      request: JSON.stringify(request),
    })
  }

  // R-646: binds a game button or sets a game's save folder (rust/core/src/library/targets.rs). `chosen`: a path for each
  // dialog shown so far; the answer is the next dialog to show, or nothing once it is written.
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

  // What a game button, or one of the game page's own buttons, opens or starts; nothing is run here.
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

  // Whatever deletes or rewrites more than one record is shown first; its token then carries it out once.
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
