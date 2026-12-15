// R-620: the small C interface M:orph calls in its own build of libarchive (src/backend/vendor/libarchive.mjs). Only
// reading, only the RAR, RAR5 and 7-Zip formats; everything stays in the WebAssembly memory. Built by build.sh.
#include <locale.h>
#include <stddef.h>

#include <archive.h>
#include <archive_entry.h>
#include <emscripten.h>

// The status of the last morph_open or morph_next call: ARCHIVE_OK, ARCHIVE_EOF, ARCHIVE_WARN or an error.
static int last_status = ARCHIVE_OK;

// A UTF-8 locale lets libarchive turn the UTF-16 names of 7z and RAR into UTF-8; in the default "C" locale every
// character outside ASCII is lost (the same setting libarchive.js uses).
EMSCRIPTEN_KEEPALIVE
struct archive *morph_open(const void *data, size_t size) {
  setlocale(LC_ALL, "C.UTF-8");
  struct archive *a = archive_read_new();
  if (!a) {
    last_status = ARCHIVE_FATAL;
    return NULL;
  }
  last_status = archive_read_support_format_rar(a);
  if (last_status == ARCHIVE_OK) last_status = archive_read_support_format_rar5(a);
  if (last_status == ARCHIVE_OK) last_status = archive_read_support_format_7zip(a);
  if (last_status == ARCHIVE_OK) last_status = archive_read_open_memory(a, data, size);
  return a;
}

// The next entry, or NULL at the end or on an error (morph_status tells which).
EMSCRIPTEN_KEEPALIVE
struct archive_entry *morph_next(struct archive *a) {
  struct archive_entry *entry = NULL;
  last_status = archive_read_next_header(a, &entry);
  return last_status == ARCHIVE_OK || last_status == ARCHIVE_WARN ? entry : NULL;
}

EMSCRIPTEN_KEEPALIVE
int morph_status(void) { return last_status; }

EMSCRIPTEN_KEEPALIVE
const char *morph_error(struct archive *a) { return archive_error_string(a); }

EMSCRIPTEN_KEEPALIVE
const char *morph_format(struct archive *a) { return archive_format_name(a); }

// Up to size bytes of the current entry; 0 at its end, below 0 on an error (a CRC error included).
EMSCRIPTEN_KEEPALIVE
int morph_read(struct archive *a, void *buffer, size_t size) {
  return (int)archive_read_data(a, buffer, size);
}

EMSCRIPTEN_KEEPALIVE
void morph_close(struct archive *a) { archive_read_free(a); }

EMSCRIPTEN_KEEPALIVE
const char *morph_entry_name(struct archive_entry *entry) { return archive_entry_pathname_utf8(entry); }

// The declared size, or -1 when the archive does not say.
EMSCRIPTEN_KEEPALIVE
double morph_entry_size(struct archive_entry *entry) {
  return archive_entry_size_is_set(entry) ? (double)archive_entry_size(entry) : -1;
}

// 1 for a regular file, 2 for a folder, 3 for a link or anything else.
EMSCRIPTEN_KEEPALIVE
int morph_entry_kind(struct archive_entry *entry) {
  unsigned int type = archive_entry_filetype(entry);
  if (type == AE_IFREG) return 1;
  if (type == AE_IFDIR) return 2;
  return 3;
}

EMSCRIPTEN_KEEPALIVE
int morph_entry_encrypted(struct archive_entry *entry) { return archive_entry_is_encrypted(entry); }

EMSCRIPTEN_KEEPALIVE
const char *morph_version(void) { return archive_version_details(); }
