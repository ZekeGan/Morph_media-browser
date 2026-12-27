# Notice

M:orph (Media Browser)
Copyright (C) 2024–2026 Zeke Gan

This program is free software: you can redistribute it and/or modify it under the terms of the **GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version**. It is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the [LICENSE](LICENSE) file for the full text.

## Additional terms (GPL-3.0 section 7)

As permitted by section 7 of the GNU GPL version 3, the following additional terms apply to this program:

1. **Marking modified versions (section 7(c)).** A modified version must be marked in a reasonable way as different from the original version, and must not be presented as the original M:orph.
2. **Name and logo (section 7(e)).** No rights are granted under trademark law for the name "M:orph", the subtitle "Media Browser" when used with it, or the M:orph mark and icons (`docs/brand/`, `src-tauri/icons/`, and the drawing in `src/ui/common/BrandMark.tsx`). See [TRADEMARK.md](TRADEMARK.md).
3. **Notices.** Copyright notices, this file and the license text must be kept in copies and modified versions, as the GPL already requires.

## Third-party software

The dependencies used by the application are licensed under MIT, Apache-2.0, BSD-3-Clause, ISC and similar licenses, which are compatible with the GPL. Two need a note:

- **jpeg-encoder** writes the thumbnails. This software is based in part on the work of the Independent JPEG Group.
- **libarchive** reads RAR and 7z comic archives. Its reading files are built into M:orph from source (`src-tauri/core/libarchive/`): libarchive (BSD-2-Clause; its RAR readers are its own implementation, not unRAR code), xz's liblzma (0BSD), zlib (zlib license) and bzip2 (bzip2 license). Their copyright notices and license texts ship with the application as `LICENSES-libarchive.txt` (source: `src-tauri/core/libarchive/LICENSES.txt`).

The license texts of the JavaScript packages whose code is in the window (React, Mantine, React Flow and others) ship with the application as `LICENSES-web.txt`. The application runs on Tauri and other Rust libraries; their license texts ship with it as `LICENSES-rust.txt`. The window is drawn by Microsoft Edge WebView2, which is part of Windows and is not included.

The application can fetch public information from third-party websites (for example E-Hentai, Steam, DLsite, VNDB and others) only when you ask it to. M:orph is not affiliated with, endorsed by or sponsored by any of them, and their names and trademarks belong to their owners.
