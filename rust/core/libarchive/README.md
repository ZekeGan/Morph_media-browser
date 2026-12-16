# libarchive (reading RAR and 7z only)

The files of [libarchive 3.8.11](https://github.com/libarchive/libarchive/releases/tag/v3.8.11) needed to read RAR, RAR5 and 7-Zip archives from memory, unchanged. The release archive is `libarchive-3.8.11.tar.gz`, SHA-256 `900fe9fc7237c2b04f090f3c3648de8fe597525771f5035016537ce2d667d12b`.

M:orph's own files here: `config.h` (what libarchive's CMake build finds on Windows), `morph_archive.c` (the few functions `../src/foreign/reader.rs` calls), `LICENSES.txt` and this page. `../build.rs` compiles every `.c` file in the folder.

To update: download the new release, check its SHA-256, replace every file here except M:orph's own with the one of the same name, adjust this page and `LICENSES.txt`, then run `pnpm test:rust` and `pnpm test archive`. A new `#include` or an unresolved name at linking means another file is needed.
