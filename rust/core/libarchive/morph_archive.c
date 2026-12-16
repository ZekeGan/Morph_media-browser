/* R-620, R-640: the small C interface the Rust side (src/foreign.rs) calls. Only reading from memory, only the RAR,
 * RAR5 and 7-Zip formats. */
#include <stddef.h>

#include "archive.h"
#include "archive_entry.h"

/* Status is ARCHIVE_OK or ARCHIVE_WARN when the archive can be read. */
struct archive *morph_open(const void *data, size_t size, int *status) {
  struct archive *a = archive_read_new();
  *status = ARCHIVE_FATAL;
  if (!a) return NULL;
  *status = archive_read_support_format_rar(a);
  if (*status == ARCHIVE_OK) *status = archive_read_support_format_rar5(a);
  if (*status == ARCHIVE_OK) *status = archive_read_support_format_7zip(a);
  /* Names a RAR 4 archive keeps as bytes are UTF-8, not the computer's old code page. */
  if (*status == ARCHIVE_OK) *status = archive_read_set_format_option(a, "rar", "hdrcharset", "UTF-8");
  if (*status == ARCHIVE_OK) *status = archive_read_open_memory(a, data, size);
  return a;
}

/* The next entry, or NULL at the end or on an error (status tells which). */
struct archive_entry *morph_next(struct archive *a, int *status) {
  struct archive_entry *entry = NULL;
  *status = archive_read_next_header(a, &entry);
  return *status == ARCHIVE_OK || *status == ARCHIVE_WARN ? entry : NULL;
}

/* 1 for RAR, 2 for 7-Zip, 0 for anything else. */
int morph_format(struct archive *a) {
  switch (archive_format(a) & ARCHIVE_FORMAT_BASE_MASK) {
    case ARCHIVE_FORMAT_RAR:
    case ARCHIVE_FORMAT_RAR_V5: return 1;
    case ARCHIVE_FORMAT_7ZIP: return 2;
    default: return 0;
  }
}

/* Up to size bytes of the current entry; 0 at its end, below 0 on an error (a CRC error included). */
ptrdiff_t morph_read(struct archive *a, void *buffer, size_t size) { return archive_read_data(a, buffer, size); }

void morph_close(struct archive *a) { archive_read_free(a); }

const wchar_t *morph_entry_name(struct archive_entry *entry) { return archive_entry_pathname_w(entry); }

/* The declared size, or -1 when the archive does not say. */
int64_t morph_entry_size(struct archive_entry *entry) {
  return archive_entry_size_is_set(entry) ? archive_entry_size(entry) : -1;
}

/* 1 for a regular file, 0 for a folder, a link or anything else. */
int morph_entry_is_file(struct archive_entry *entry) { return archive_entry_filetype(entry) == AE_IFREG; }

int morph_entry_encrypted(struct archive_entry *entry) { return archive_entry_is_encrypted(entry); }
