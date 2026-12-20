import type { SearchResult } from '../shared/explorer'
import type { Snapshot } from '../shared/model'
import type { StableQuery } from '../shared/query'

import { coreOperation } from './core'
import type { Library as LibraryClass } from './library'

type LibraryLike = Pick<LibraryClass, keyof LibraryClass>

// The search index is in rust/core/src/search.rs, and what a folder is found by in library/index.rs. Every message waits
// for the one before it.
export class SearchIndex {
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

  // Brings the index up to the collection; `force` writes all of it again. A snapshot: a made-up collection of a test.
  sync(source: LibraryLike | Snapshot, force = false): Promise<void> {
    return this.later(async () =>
      this.ask('searchSync', {
        force,
        ...('opened' in source
          ? { store: await source.opened() }
          : { snapshot: JSON.stringify(source) }),
      })
    )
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
