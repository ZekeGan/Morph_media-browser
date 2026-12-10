# Notice

M:orph (Media Browser)
Copyright (C) 2024–2026 Zeke Gan

This program is free software: you can redistribute it and/or modify it under the terms of the **GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version**. It is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the [LICENSE](LICENSE) file for the full text.

## Additional terms (GPL-3.0 section 7)

As permitted by section 7 of the GNU GPL version 3, the following additional terms apply to this program:

1. **Marking modified versions (section 7(c)).** A modified version must be marked in a reasonable way as different from the original version, and must not be presented as the original M:orph.
2. **Name and logo (section 7(e)).** No rights are granted under trademark law for the name "M:orph", the subtitle "Media Browser" when used with it, or the M:orph mark and icons (`docs/brand/`, `build/icon.*`, `build/icons/`, and the drawing in `src/common/BrandMark.tsx`). See [TRADEMARK.md](TRADEMARK.md).
3. **Notices.** Copyright notices, this file and the license text must be kept in copies and modified versions, as the GPL already requires.

## Additional permission for 7-Zip (GPL-3.0 section 7)

As a special exception, the copyright holder of M:orph gives you permission to convey this program, and modified versions of it, together with the **7z-wasm** package (7-Zip compiled to WebAssembly, licensed under the GNU LGPL with the unRAR restriction), and to combine and link this program with that package, even though the unRAR restriction is a further restriction under the GPL. The 7z-wasm package itself remains under its own license, which you must follow. If you modify this program, you may extend this exception to your version, but you are not obliged to do so; if you do not, delete this exception from your version.

## Third-party software

Most dependencies used by the application are licensed under MIT, Apache-2.0, BSD-3-Clause, ISC or the LGPL, which are compatible with the GPL. Two need a note:

- **sharp** (`@img/sharp-win32-x64`) bundles libvips under the LGPL-3.0-or-later, which is compatible with the GPL-3.0.
- **7z-wasm** is 7-Zip under the LGPL with the unRAR restriction: the unRAR code may not be used to re-create the RAR compression algorithm. That restriction is not compatible with the GPL on its own; the additional permission above allows M:orph to be distributed with it.

Their license texts are available in the installed packages (`pnpm licenses list`). The Electron runtime bundles Chromium and Node.js under their own licenses.

The application can fetch public information from third-party websites (for example E-Hentai, Steam, DLsite, VNDB and others) only when you ask it to. M:orph is not affiliated with, endorsed by or sponsored by any of them, and their names and trademarks belong to their owners.
