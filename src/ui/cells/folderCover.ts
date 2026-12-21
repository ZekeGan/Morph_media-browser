import { mediaUrl } from '../../shared/mediaUrl'
import type { Asset, FolderRow } from '../../shared/model'

// R-437: the one rule for a folder's cover, whatever its kind, shared by cards and the right panel: the picture chosen
// as cover, else the first picture of the record that is not a source extra (screenshot, hero, logo, icon), else - read
// by the Rust media server (the cover/ address, src-tauri/core/src/media_server/http.rs) - the first track's embedded cover, the
// one image named cover/folder/front/artist, or the first image file directly inside the folder.
export function folderCoverAsset(row?: FolderRow): Asset | undefined {
  const assets = row?.record?.assets ?? []
  return (
    assets.find((asset) => asset.assetId === row?.record?.details?.bannerAssetId) ??
    assets.find((asset) => !asset.role)
  )
}

// `full` (R-499): the original picture instead of the thumbnail, for the right panel where it is drawn large.
export function folderCoverPicture(
  row?: FolderRow,
  full = false
): { src: string; alt: string } | undefined {
  if (!row) return undefined
  const asset = folderCoverAsset(row)
  return asset
    ? { src: mediaUrl(`asset/${row.rowId}/${asset.assetId}`), alt: asset.originalName }
    : { src: mediaUrl(`cover/${row.rowId}${full ? '?full=1' : ''}`), alt: row.name }
}
