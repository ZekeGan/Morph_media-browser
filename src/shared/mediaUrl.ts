// R-627: every media address (images, streams, covers, archive pages) is made here, so the host decides where
// media is served from: the Rust shell gives the page window.__MORPH_MEDIA_BASE__ in its initialization script
// (rust/adapter.js). Only unit tests use the media:// default.
declare global {
  var __MORPH_MEDIA_BASE__: string | undefined
}

// The embedded cover of the audio file at this 'file/' address.
export function audioCoverUrl(fileUrl: string) {
  return fileUrl.replace(mediaUrl('file/'), mediaUrl('audio-cover/'))
}

// path: '<host>/<rest>', for example 'file/<rowId>/<fileId>' or 'cover/<rowId>?full=1'.
export function mediaUrl(path: string) {
  return (globalThis.__MORPH_MEDIA_BASE__ ?? 'media://') + path
}
