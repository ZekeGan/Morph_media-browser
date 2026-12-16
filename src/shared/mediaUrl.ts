// R-627: every media address (images, streams, covers, archive pages) is made here, so the host decides where
// media is served from: the Node sidecar sets the base before anything asks for an address - itself through
// setMediaUrlBase, the page through window.__MORPH_MEDIA_BASE__ in its initialization script. Only unit tests use
// the media:// default.
declare global {
  var __MORPH_MEDIA_BASE__: string | undefined
}

let base: string | undefined

export function setMediaUrlBase(value: string) {
  base = value
}

// The embedded cover of the audio file at this 'file/' address.
export function audioCoverUrl(fileUrl: string) {
  return fileUrl.replace(mediaUrl('file/'), mediaUrl('audio-cover/'))
}

// path: '<host>/<rest>', for example 'file/<rowId>/<fileId>' or 'cover/<rowId>?full=1'.
export function mediaUrl(path: string) {
  return (base ?? globalThis.__MORPH_MEDIA_BASE__ ?? 'media://') + path
}
