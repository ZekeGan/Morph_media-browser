import type { FolderFacts } from '../shared/explorer'

import { coreOperation } from './core'

// R-438: what a card can say about an album or video folder without opening it, kept in a local index
// (rust/core/src/facts.rs). `pause`: milliseconds between two tracks when lengths are read, for tests.
export class MediaFacts {
  private opened: Promise<unknown>

  constructor(
    private file: string,
    pause = 0
  ) {
    this.opened = coreOperation('factsOpen', { index: file, pause })
    // Whoever asks next is told that it failed.
    this.opened.catch(() => {})
  }

  async read(folder: string): Promise<FolderFacts> {
    await this.opened
    return coreOperation('facts', { index: this.file, path: folder })
  }

  async close() {
    // The window may have gone first, and the index with it.
    await this.opened.catch(() => {})
    await coreOperation('factsClose', { index: this.file }).catch(() => {})
  }
}
