#!/usr/bin/env bash
# R-620: builds src/backend/vendor/libarchive.mjs, M:orph's own WebAssembly build of libarchive for reading CBR (RAR) and
# CB7 (7z), from pinned, checksummed sources. Runs in the emscripten/emsdk container (see
# .github/workflows/libarchive-wasm.yml); the result is committed, so building the app needs no emscripten.
# Modelled on libarchive.js (lib/tools in nika-begiashvili/libarchivejs): emscripten's zlib and bzip2 ports, xz built
# from source, and a UTF-8 locale for the entry names. Unlike it: newer libarchive, reading only, no OpenSSL, and only
# the RAR, RAR5 and 7-Zip formats are compiled in. Memory is capped at 2 GB so pointers stay positive in JavaScript.
set -euo pipefail

LIBARCHIVE_VERSION=3.8.11
LIBARCHIVE_SHA256=900fe9fc7237c2b04f090f3c3648de8fe597525771f5035016537ce2d667d12b
XZ_VERSION=5.8.5
XZ_SHA256=7393bd41ebac79c9817547f27b599a55db5574978f5902453f5a9e6665fec789

here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
work=$(mktemp -d)
prefix="$work/prefix"
ports="-sUSE_ZLIB=1 -sUSE_BZIP2=1"
jobs=$(nproc)

fetch() {
  curl -fsSL "$1" -o "$2"
  echo "$3  $2" | sha256sum -c -
  tar xf "$2"
}

cd "$work"
fetch "https://github.com/tukaani-project/xz/releases/download/v$XZ_VERSION/xz-$XZ_VERSION.tar.gz" \
  xz.tar.gz "$XZ_SHA256"
fetch "https://github.com/libarchive/libarchive/releases/download/v$LIBARCHIVE_VERSION/libarchive-$LIBARCHIVE_VERSION.tar.gz" \
  libarchive.tar.gz "$LIBARCHIVE_SHA256"

# liblzma, for the LZMA and LZMA2 coders of 7z (and RAR5's filters need nothing more).
cd "$work/xz-$XZ_VERSION"
CFLAGS="-O2" emconfigure ./configure --prefix="$prefix" --enable-static --disable-shared --disable-threads \
  --disable-xz --disable-xzdec --disable-lzmadec --disable-lzmainfo --disable-lzma-links --disable-scripts \
  --disable-doc --disable-nls
emmake make -j"$jobs"
emmake make install

cd "$work/libarchive-$LIBARCHIVE_VERSION"
CPPFLAGS="-I$prefix/include" LDFLAGS="-L$prefix/lib" CFLAGS="-O2 $ports" \
  emconfigure ./configure --prefix="$prefix" --enable-static --disable-shared \
  --disable-bsdtar --disable-bsdcat --disable-bsdcpio --disable-bsdunzip --disable-xattr --disable-acl \
  --with-zlib --with-bz2lib --with-lzma --without-openssl --without-nettle --without-mbedtls --without-xml2 \
  --without-expat --without-lz4 --without-zstd --without-lzo2 --without-cng --without-libb2
emmake make -j"$jobs"
emmake make install

functions=_malloc,_free,_morph_open,_morph_next,_morph_status,_morph_error,_morph_format,_morph_read,_morph_close
functions=$functions,_morph_entry_name,_morph_entry_size,_morph_entry_kind,_morph_entry_encrypted,_morph_version
mkdir -p "$root/src/backend/vendor"
emcc -O2 "$here/morph_archive.c" -I"$prefix/include" "$prefix/lib/libarchive.a" "$prefix/lib/liblzma.a" $ports \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createLibarchive -sENVIRONMENT=node -sSINGLE_FILE=1 \
  -sALLOW_MEMORY_GROWTH=1 -sMAXIMUM_MEMORY=2GB -sEXPORTED_FUNCTIONS="$functions" \
  -sEXPORTED_RUNTIME_METHODS=cwrap,UTF8ToString,HEAPU8 -sINCOMING_MODULE_JS_API=print,printErr \
  -o "$root/src/backend/vendor/libarchive.mjs"
node -e "import('$root/src/backend/vendor/libarchive.mjs').then(async (m) => { const lib = await m.default(); console.log(lib.UTF8ToString(lib._morph_version())) })"
