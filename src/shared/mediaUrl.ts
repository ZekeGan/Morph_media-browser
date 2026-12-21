// R-627: every media address (images, streams, covers, archive pages) is made here, so the host decides where
// media is served from: the Rust shell gives the page window.__MORPH_MEDIA_BASE__ in its initialization script
// (src-tauri/adapter.js). Only unit tests use the media:// default.
declare global {
  var __MORPH_MEDIA_BASE__: string | undefined
  var __MORPH_VIEW_BASE__: string | undefined
}

// The embedded cover of the audio file at this 'file/' address.
export function audioCoverUrl(fileUrl: string) {
  return fileUrl.replace(mediaUrl('file/'), mediaUrl('audio-cover/'))
}

// path: '<host>/<rest>', for example 'file/<rowId>/<fileId>' or 'cover/<rowId>?full=1'.
export function mediaUrl(path: string) {
  return (globalThis.__MORPH_MEDIA_BASE__ ?? 'media://') + path
}

const SIZABLE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp'])

// R-634: asks the local media server for a viewport-sized copy of large static images so Chromium never decodes a
// 48 MB 4000x3000 bitmap for a 900 px viewport. Rounded up in 160 px buckets so slight resizes reuse the same URL.
export function sizedImageUrl(
  url: string,
  mime: string,
  limits?: { w?: number; h?: number },
  step = 160
) {
  if (!limits || !SIZABLE_MIMES.has(mime)) return url
  const mediaBase = globalThis.__MORPH_MEDIA_BASE__ ?? 'media://'
  const viewBase = globalThis.__MORPH_VIEW_BASE__
  const rest = url.startsWith(mediaBase)
    ? url.slice(mediaBase.length)
    : viewBase && url.startsWith(viewBase)
      ? url.slice(viewBase.length)
      : ''
  if (!rest.startsWith('file/') && !rest.startsWith('archive/')) return url
  const params: string[] = []
  const quantize = (value?: number) => {
    if (!value || !Number.isFinite(value) || value <= 0) return undefined
    return Math.min(3840, Math.max(320, Math.ceil(value / step) * step))
  }
  const w = quantize(limits.w)
  const h = quantize(limits.h)
  if (w) params.push('w=' + w)
  if (h) params.push('h=' + h)
  if (!params.length) return url
  return url + (url.includes('?') ? '&' : '?') + params.join('&')
}

// R-670: routes viewer image loads over the dedicated high-priority loopback port (`__MORPH_VIEW_BASE__`) so they
// never queue behind Gallery's 6-connection thumbnail burst on `__MORPH_MEDIA_BASE__`.
export function viewerImageUrl(
  url: string,
  mime: string,
  limits?: { w?: number; h?: number },
  step = 160
) {
  const mediaBase = globalThis.__MORPH_MEDIA_BASE__ ?? 'media://'
  const viewBase = globalThis.__MORPH_VIEW_BASE__
  let target = url
  if (viewBase && viewBase !== mediaBase && url.startsWith(mediaBase)) {
    const rest = url.slice(mediaBase.length)
    if (rest.startsWith('file/') || rest.startsWith('archive/')) {
      target = viewBase + rest
    }
  }
  return sizedImageUrl(target, mime, limits, step)
}
