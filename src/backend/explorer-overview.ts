import { type ExplorerRequest, type OverviewResult } from '../shared/explorer'

import { coreOperation } from './core'
import type { Explorer } from './explorer'
import { type ListedEntry, served } from './explorer-content'

type Listed = ListedEntry & { rowId: string; folderName: string; sourcePath: string }

// R-646: the files of a folder, or of it and the folders below it, are gathered in batches by Rust
// (rust/core/src/content.rs); here they get their addresses.
export async function overview(
  ex: Explorer,
  request: Extract<ExplorerRequest, { action: 'overview' }>
): Promise<OverviewResult> {
  const store = await ex.library.opened()
  const { action: _, ...asked } = request
  const result = await coreOperation<Omit<OverviewResult, 'entries'> & { entries: Listed[] }>(
    'overview',
    { store, ...asked }
  )
  return { ...result, entries: result.entries.map((entry) => served(ex, entry.rowId, entry)) }
}
