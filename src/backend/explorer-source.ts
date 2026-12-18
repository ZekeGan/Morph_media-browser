// A website's preview and a picture from an address, as the window sees them (R-646). Rust keeps what was fetched
// under a token (rust/core/src/library/imports.rs) and writes the chosen values and pictures into the record itself,
// so the window only ever names what it wants by token and position, never by address or path.
import type { ExplorerRequest, MetadataPreview } from '../shared/explorer'
import type { MetadataSourceId } from '../shared/sources'

import type { Explorer } from './explorer'
import { fetchImageUrl, metadata } from './sources'

const dataUrl = (picture: { mime: string; bytes: Buffer }) =>
  'data:' + picture.mime + ';base64,' + picture.bytes.toString('base64')

export async function metadataPreview(
  ex: Explorer,
  source: string,
  provider?: MetadataSourceId,
  version: { release?: string | null; trackCount?: number } = {}
): Promise<MetadataPreview> {
  const item = await metadata(source, provider, {
    keyFor: (site) => ex.desktop.keyStore?.get(site) ?? Promise.resolve(undefined),
    languages: ex.desktop.sourceLanguages?.(),
    ...version,
    hold: true,
  })
  const preview: MetadataPreview = { ...item.preview, token: item.token! }
  // The window gets the pictures as data addresses and names the ones to keep by position.
  if (item.images?.length) {
    preview.images = item.images.map((i) => ({
      role: i.role,
      ...(i.n ? { n: i.n } : {}),
      image: dataUrl(i),
    }))
  }
  return preview
}

export async function imageUrlPreview(url: string) {
  const item = await fetchImageUrl(url, true)
  return { token: item.token!, image: dataUrl(item), name: item.name, size: item.bytes.length }
}

export const applyImageUrl = (
  ex: Explorer,
  req: Extract<ExplorerRequest, { action: 'imageUrlApply' }>
) => ex.library.importPicture(req.rowId, req.revision, { token: req.token, cover: req.cover })

export const applyMetadata = (
  ex: Explorer,
  req: Extract<ExplorerRequest, { action: 'metadataApply' }>
) => ex.library.importSource(req.rowId, req.revision, req)
