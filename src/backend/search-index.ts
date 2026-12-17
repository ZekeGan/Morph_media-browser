import { createHash } from 'node:crypto'

import { cellLists } from '../shared/cellLists'
import type { SearchResult } from '../shared/explorer'
import { readDate } from '../shared/fields'
import { fieldValue, type FolderRow, type Snapshot } from '../shared/model'
import type { StableQuery } from '../shared/query'

import { coreOperation } from './core'

type Linked = Snapshot['projects'][number]
type Indexed = {
  id: string
  project: string
  name: string
  path: string
  values: { field: string; key: string; type: string; value: unknown }[]
}

const searchable = ['string', 'tags', 'number', 'datetime', 'boolean', 'enum', 'url', 'date']
// Folders sent to the index in one message, so that a large collection does not hold up the other requests.
const BATCH = 500

// What a search needs to know about the projects themselves.
function contextOf(snapshot: Snapshot, fields: SearchResult['fields']) {
  // A field that a cell lists first with fallback fields also finds what is stored in those fallbacks (one value
  // that may come from several source sites).
  const chains = new Map<string, Set<string>>()
  const groups: Record<string, string[]> = {}
  for (const { project } of snapshot.projects) {
    for (const group of project?.fieldGroups ?? []) {
      chains.set(group.groupId, new Set(group.memberIds))
      groups[group.groupId] = group.memberIds
    }
  }
  for (const { project } of snapshot.projects) {
    for (const cell of project ? cellLists(project).flatMap((list) => list.cells) : []) {
      if (!cell.attributeId || !cell.fallbackIds?.length) continue
      const chain = chains.get(cell.attributeId) ?? new Set<string>()
      for (const id of cell.fallbackIds) chain.add(id)
      chains.set(cell.attributeId, chain)
    }
  }
  return {
    projects: snapshot.projects.map((linked) => ({
      id: linked.projectId,
      root: linked.root,
      unread: !!linked.error,
    })),
    fields,
    chains: Object.fromEntries([...chains].map(([id, chain]) => [id, [...chain]])),
    groups,
    words: snapshot.projects.flatMap(({ projectId, project }) =>
      (project?.fieldBindings ?? [])
        .filter((field) => field.trueLabel || field.falseLabel)
        .map((field) => ({
          projectId,
          attributeId: field.attributeId,
          yes: field.trueLabel,
          no: field.falseLabel,
        }))
    ),
  }
}

// The search index itself is in rust/core/src/search.rs. Here is what the folders' records say: the values each folder
// is found by, and which folders changed since the index was last brought up to date.
export class SearchIndex {
  private versions = new Map<string, string>()
  private context = ''
  // Every message waits for the one before it.
  private tail: Promise<unknown>

  constructor(readonly file: string) {
    this.tail = this.ask('searchOpen')
    // Whoever asks next is told that it failed.
    this.tail.catch(() => {})
  }

  private ask<T>(op: string, args: object = {}) {
    return coreOperation<T>(op, { index: this.file, ...args })
  }

  private later<T>(job: () => Promise<T>): Promise<T> {
    const task = this.tail.then(job, job)
    this.tail = task.catch(() => {})
    return task
  }

  close(): Promise<void> {
    // The window may have gone first, and the index with it.
    return this.later(() => this.ask<void>('searchClose')).catch(() => {})
  }

  sync(snapshot: Snapshot, force = false): Promise<void> {
    return this.later(() => this.update(snapshot, force))
  }

  private async update(snapshot: Snapshot, force: boolean) {
    const fields = new Map<string, SearchResult['fields'][number]>()
    const projects = new Map(
      snapshot.projects.map((linked) => [
        linked.projectId,
        {
          linked,
          bindings: new Map(
            linked.project?.fieldBindings.map((field) => [
              field.attributeId,
              { alias: field.alias, key: field.alias.toLocaleLowerCase(), type: field.type },
            ])
          ),
        },
      ])
    )
    const present = new Set(snapshot.rows.map((row) => row.rowId))
    const removed = [...this.versions.keys()].filter((id) => !present.has(id))
    const changed: { row: Indexed; signature: string }[] = []
    for (const row of snapshot.rows) {
      const project = projects.get(row.projectId)
      const values = this.values(row, project?.bindings, fields)
      if (project) this.projectFields(project.linked, fields)
      // Compare all searchable inputs. This still detects in-place value, path and alias edits without relying on
      // revisions.
      const signature = createHash('sha256')
        .update(JSON.stringify([row.projectId, values]))
        .digest('hex')
      if (!force && this.versions.get(row.rowId) === signature) continue
      const { rowId: id, projectId, name, path } = row
      changed.push({ row: { id, project: projectId, name, path, values }, signature })
    }
    const context = contextOf(snapshot, [...fields.values()])
    const contextText = JSON.stringify(context)
    if (contextText !== this.context || removed.length) {
      await this.ask('searchSync', { context, removed, rows: [] })
      this.context = contextText
      for (const id of removed) this.versions.delete(id)
    }
    for (let at = 0; at < changed.length; at += BATCH) {
      const batch = changed.slice(at, at + BATCH)
      await this.ask('searchSync', { removed: [], rows: batch.map(({ row }) => row) })
      for (const { row, signature } of batch) this.versions.set(row.id, signature)
    }
  }

  // What a folder is found by: its name, its path and its fields, with this project's own values first.
  private values(
    row: FolderRow,
    bindings: Map<string, { alias: string; key: string; type: string }> | undefined,
    fields: Map<string, SearchResult['fields'][number]>
  ): Indexed['values'] {
    const values: Indexed['values'] = [
      { field: '@name', key: 'folder_name', type: 'string', value: row.name },
      { field: '@path', key: 'path', type: 'string', value: row.path },
    ]
    const all = new Map(
      [
        ...(row.record?.attributes ?? []),
        ...(row.record?.projectOverrides[row.projectId] ?? []),
      ].map((attribute) => [attribute.attributeId, attribute])
    )
    for (const { attributeId, key, type } of all.values()) {
      if (!searchable.includes(type)) continue
      const binding = bindings?.get(attributeId)
      const alias = binding?.alias ?? key
      const value = fieldValue(row, attributeId)
      const dateType =
        binding?.type === 'date' || binding?.type === 'datetime' ? binding.type : undefined
      values.push({
        field: attributeId,
        key: binding?.key ?? alias.toLocaleLowerCase(),
        type,
        // Text in a date field is indexed as the date it reads as, so date comparisons find it (R-240).
        value: dateType ? (readDate(value, dateType) ?? value) : value,
      })
      fields.set(`${row.projectId}/${attributeId}`, {
        key: alias,
        type,
        projectId: row.projectId,
        attributeId,
      })
    }
    return values
  }

  private projectFields(
    { projectId, project }: Linked,
    fields: Map<string, SearchResult['fields'][number]>
  ) {
    for (const { attributeId, alias, type } of project?.fieldBindings ?? []) {
      fields.set(`${projectId}/${attributeId}`, { key: alias, type, projectId, attributeId })
    }
    // A field group can be searched by its name; any member holding the value finds the folder.
    for (const { groupId, name, memberIds } of project?.fieldGroups ?? []) {
      const first = project!.fieldBindings.find((field) => field.attributeId === memberIds[0])
      fields.set(`${projectId}/${groupId}`, {
        key: name,
        type: first?.type ?? 'string',
        projectId,
        attributeId: groupId,
      })
    }
  }

  search(
    query: string,
    projectId?: string,
    offset = 0,
    limit = 100,
    saved?: StableQuery
  ): Promise<SearchResult> {
    return this.later(() => this.ask('search', { query, projectId, offset, limit, saved }))
  }
}
