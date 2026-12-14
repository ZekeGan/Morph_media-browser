<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/morph-mark-dark.svg">
    <img src="docs/brand/morph-mark-light.svg" alt="M:orph" width="96">
  </picture>
</p>

<p align="center">
  English · <a href="docs/guides/README.zh-TW.md">繁體中文</a> · <a href="docs/guides/README.zh-CN.md">简体中文</a> · <a href="docs/guides/README.ja.md">日本語</a>
</p>

**Browse your local folders in a layout you pick, without moving your files.**

M:orph is a local folder browser for Windows. Keep your manga, novels, photo albums, music, videos, or games right in their original folders. Add covers, tags, and ratings, and arrange the card layout however you like, with no renaming or reorganizing required.

## Features

- **Switch views**: Browse the same collection as cards, a table, or a folder tree. Each project keeps its own filters and sort order.
- **Custom card layouts**: Drag covers, titles, tags, and ratings onto the canvas and preview them with your actual folders.
- **View and launch inside the app**: Open images, manga, novels, music, and subtitled videos directly, or set up how games launch (including Locale Emulator and Flash).
- **Fetch metadata only when you ask**: Search by title or paste a URL, preview the result, and import only the fields you want without overwriting the rest.
- **Three themes and five languages**: Ships with Dark, Frosted Glass, and Paper & Ink themes, plus English, Traditional Chinese, Simplified Chinese, Japanese, and Spanish.

## Demos

The UI is shown in English below. You can switch languages in Settings.

### Arrange your own card layout

Open the layout editor → drag in a cover or field → preview with real data and save.

![Card layout editor demo](docs/images/demo-editor.gif)

### Browse the same collection in different views

Card → Table → Tree, then click an item to preview it.

![Switching between Card, Table, and Tree views and previewing a folder](docs/images/demo-views.gif)

## Screenshots

<table>
  <tr>
    <td width="33%" align="center"><img src="docs/images/01-main-card.png" alt="Card view"><br><sub><b>Card view</b></sub></td>
    <td width="33%" align="center"><img src="docs/images/02-table.png" alt="Table view"><br><sub><b>Table view</b></sub></td>
    <td width="33%" align="center"><img src="docs/images/03-tree.png" alt="Tree view"><br><sub><b>Tree view</b></sub></td>
  </tr>
</table>

<table>
  <tr>
    <td width="50%" align="center"><img src="docs/images/06-theme-glass.png" alt="Frosted Glass theme"><br><sub><b>Frosted Glass</b></sub></td>
    <td width="50%" align="center"><img src="docs/images/07-theme-paper.png" alt="Paper and Ink theme"><br><sub><b>Paper &amp; Ink</b></sub></td>
  </tr>
</table>

## Getting started

1. Download the Windows **Installer** (`Morph-Setup-*.exe`, no admin rights needed) or **Portable** build (`Morph-Portable-*.exe`, double-click to run) from [GitHub Releases](https://github.com/ZekeGan/Morph_media-browser/releases). If Windows SmartScreen shows up on first launch, click **More info → Run anyway**.
2. Click **New project** in the bottom-left and choose your collection folder.
3. Start browsing, or open the layout editor from the toolbar to adjust how cards look.

For full walkthroughs, data locations, backups, and recovery, see the [5-Minute User Guide](docs/guides/USER_GUIDE.md).

## Three promises

1. **Your original files stay untouched.** M:orph never moves, renames, or deletes your folders or files on its own.
2. **No writing inside game folders.** Detected game root directories are skipped automatically, so no `.morph` folder or extra files are created inside them.
3. **Metadata stays with your folders, offline by default.** Covers and tags live inside a hidden `.morph` directory in each folder, so if you move a folder to another drive, your metadata moves with it. M:orph only goes online when you actively search a site or import an image.

## What is supported

- **Windows x64** only for now. macOS and Linux builds are not available yet.
- The built-in viewer handles standard image, audio, and video formats, plus CBZ/CBR/ZIP/7z archives, TXT/EPUB, PDF, and Markdown. Videos with unsupported codecs can be opened in an external player.
- Metadata sources: Steam, DLsite, VNDB, Bangumi, AniList, E-Hentai/ExHentai, Hitomi, Pixiv, MusicBrainz, Open Library, and Wikimedia Commons (a source may stop working temporarily if a site changes its layout, blocks a region, or requires an API key).

## License

[GNU GPL v3 or later](LICENSE), Copyright © 2024–2026 Zeke Gan.

- ✅ Free to use, modify, and share.
- ✅ If you distribute modified versions, you must publish their source code under the same license.
- ❌ The "M:orph" name and logo are not covered by this license. See [TRADEMARK.md](TRADEMARK.md) and [NOTICE.md](NOTICE.md).

## Code Signing Policy

Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/). *(Application in progress: until it is approved, release builds are not signed.)*

- **What is signed**: only the Windows installer and portable builds published on this repository's [Releases](https://github.com/ZekeGan/Morph_media-browser/releases) page. They are built from the tagged source by GitHub Actions ([release workflow](.github/workflows/release.yml)); builds made anywhere else are never signed. The bundled libarchive WebAssembly is built from pinned, checksummed sources by [its own workflow](.github/workflows/libarchive-wasm.yml).
- **Team roles**:
  - Committers and reviewers: [Zeke Gan](https://github.com/ZekeGan)
  - Approvers (each signing request is approved by hand): [Zeke Gan](https://github.com/ZekeGan)
- **Privacy policy**: This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it. M:orph contacts a website only when you search or import information from it (for example a name search, or adding a cover from a URL); there is no telemetry and no automatic update check.

## Reporting issues

For bugs or suggestions, open an issue on [GitHub Issues](https://github.com/ZekeGan/Morph_media-browser/issues) with your M:orph version, Windows version, steps to reproduce, and screenshots. Hide personal folder paths, and do not upload private collections or unauthorized files. For security vulnerabilities, report them privately following [SECURITY.md](SECURITY.md).

## Project status

The current version is **0.44.0-beta.1** (public beta, before 1.0). Keep a backup, or use the built-in backup tool, before trying it out. The author leads product direction, requirements, and final review, with AI assisting on implementation.

[Changelog](CHANGELOG.md) · [User guide](docs/guides/USER_GUIDE.md) · [Contributing](CONTRIBUTING.md) · [Developer docs](docs/README.md)
