// R-620: types for src/backend/vendor/libarchive.mjs, M:orph's own WebAssembly build of libarchive
// (scripts/libarchive-wasm). Pointers are offsets in HEAPU8; the morph_* functions are in morph_archive.c.
export interface LibarchiveModule {
  HEAPU8: Uint8Array
  UTF8ToString(pointer: number): string
  _malloc(size: number): number
  _free(pointer: number): void
  _morph_open(data: number, size: number): number
  _morph_next(archive: number): number
  _morph_status(): number
  _morph_error(archive: number): number
  _morph_format(archive: number): number
  _morph_read(archive: number, buffer: number, size: number): number
  _morph_close(archive: number): void
  _morph_entry_name(entry: number): number
  _morph_entry_size(entry: number): number
  _morph_entry_kind(entry: number): number
  _morph_entry_encrypted(entry: number): number
  _morph_version(): number
}

declare function createLibarchive(options?: {
  print?: (line: string) => void
  printErr?: (line: string) => void
}): Promise<LibarchiveModule>

export default createLibarchive
