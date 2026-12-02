<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/morph-mark-dark.svg">
    <img src="docs/brand/morph-mark-light.svg" alt="M:orph" width="96">
  </picture>
  <br>
  M:orph
</h1>

<p align="center"><strong>Media Browser</strong><br><em>The same collection, shown a different way.</em></p>

<p align="center">
  English · <a href="README.zh-TW.md">繁體中文</a> · <a href="README.ja.md">日本語</a>
</p>

**M:orph** is a Windows-first **local media collection browser**.

If you keep manga, novels, photo albums, music, videos, or games directly in folders on your computer, M:orph lets you add covers, tags, and ratings—and design your own browsing interface—**without moving or renaming any of your original files**.

<p align="center">
  <img src="docs/images/01-main-card.png" width="840" alt="M:orph dark theme card mode main window">
</p>

---

## Core Features

### 1. Three browsing modes for the same collection
Switch freely between **Card** (cover browsing / masonry), **Table** (sortable columns and side-by-side comparison), and **Tree** (folder hierarchy), or switch to a flat **File Overview**. Each project remembers its own filters, sort order, and view preferences.

<table>
  <tr>
    <td align="center"><img src="docs/images/02-table.png" alt="Table mode"><br>Table</td>
    <td align="center"><img src="docs/images/03-tree.png" alt="Tree mode"><br>Tree</td>
  </tr>
</table>

### 2. Design your own layout: drag-and-drop card editor
Drag covers, titles, tags, ratings, or launch buttons from the palette, start from built-in presets, and preview live with real data from your collection. Supports **multi-source fallback field groups**—for example, show the Steam title first, then fall back to DLsite or your manual title when missing.

<p align="center">
  <img src="docs/images/04-editor.png" width="840" alt="M:orph visual layout editor">
</p>

### 3. Browse, read, play, and launch games in one place
No app-switching needed: read manga and webtoons (including direct CBZ/CBR/ZIP/7z archive reading), read horizontal or vertical novels (TXT/EPUB), play music albums with a persistent bottom player and cross-project queue, watch videos with external or embedded subtitles, and launch games with custom actions, Locale Emulator, or Flash. Detected game root folders are automatically protected so M:orph never writes inside them.

### 4. Fill in metadata from websites, stored right with your folders
Search by title or paste a URL to preview and selectively import fields from **Steam, DLsite, VNDB, Bangumi, AniList, E-Hentai / ExHentai, Hitomi, Pixiv, MusicBrainz, Open Library, and Wikimedia Commons** (connects only when you ask). All collection info is saved in a hidden `.morph` directory inside each folder (backward-compatible with legacy `.media-viewer` with automatic migration), so moving drives or switching PCs restores everything intact. Missing roots, duplicate IDs, and damaged records can be inspected and recovered from **Problems & Recovery** in the status bar.

### 5. Three themes × five languages × narrow-window adaptive layout
Includes **Dark**, **Frosted Glass**, and **Warm Paper** themes in five languages (Traditional Chinese, Simplified Chinese, English, Japanese, and Spanish) applied immediately on selection. Toolbars and detail panels automatically collapse on narrow windows without crowding your content.

<table>
  <tr>
    <td align="center"><img src="docs/images/06-theme-glass.png" alt="Frosted glass theme"><br>Frosted Glass</td>
    <td align="center"><img src="docs/images/07-theme-paper.png" alt="Warm paper theme"><br>Warm Paper</td>
    <td align="center"><img src="docs/images/08-narrow.png" alt="900px narrow window"><br>900px Narrow</td>
  </tr>
</table>

---

## Download & Quick Start

> **New to M:orph? Start here: [5-Minute User Guide](docs/guides/USER_GUIDE.md)**

Download the Windows builds from [GitHub Releases](https://github.com/ZekeGan/Morph_media-browser/releases) (currently **0.43 Beta**):

| Build | Description |
| :--- | :--- |
| **Installer** `Morph-Setup-*.exe` | Installs for the current user; no administrator privileges required. |
| **Portable** `Morph-Portable-*.exe` | Double-click to run immediately; great for trying out M:orph. |

Beta builds are not code-signed yet. If Windows SmartScreen appears on first launch, click **More info → Run anyway**.

---

## Build from Source

Requirements: **Node.js 24+**, **pnpm 10+** (Windows-first).

```bash
git clone https://github.com/ZekeGan/Morph_media-browser.git
cd Morph_media-browser
pnpm install
pnpm dev
```

### Common Commands

| Command | Purpose |
| :--- | :--- |
| `pnpm dev` | Start Electron + Vite dev mode with hot reload |
| `pnpm build` | Type-check (`tsc --noEmit`) + build `out/` |
| `pnpm test` | Run all unit tests in parallel with Node 24 (`tests/*.test.ts`) |
| `pnpm test:ui:smoke` | Run the 6 core Electron UI smoke tests (~45s) |
| `pnpm test:ui:changed` | Run only the UI tests mapped to current changes |
| `pnpm check:static` | Static checks (UI names, i18n coverage, layer boundaries, area registry, doc links) |
| `pnpm dist` | Build and package Windows installer & portable builds to `release/` |

### Repository Map

- `src/`: React UI (`browse/`, `panel/`, `editor/`, `reader/`, `novel/`, `media/`, `game/`, `settings/`, `storage/`)
- `electron/`: Main process, folder scanning, SQLite index, and website metadata sources (`sources/`)
- `shared/`: Shared data models, validation, schema upgrades, and search query syntax
- `src/i18n/messages.json`: Five-language UI dictionary (lazy-loaded per locale at build time)
- `docs/areas.json`: Feature area and test registry (update when adding or moving source/test files)

Tech stack: Electron, React 19, Vite 8, TypeScript, Mantine 8, Node SQLite, Playwright. See [CONTRIBUTING.md](CONTRIBUTING.md), [CLAUDE.md](CLAUDE.md), and [Architecture](docs/architecture/ARCHITECTURE.md) for development guidelines and internals.

---

## Status & License

- **Status**: **0.43 Beta** (see [CHANGELOG.md](CHANGELOG.md) and [WORK_ITEMS.md](docs/WORK_ITEMS.md)) · **Human-led, AI-built**
- **Docs**: [User Guide](docs/guides/USER_GUIDE.md) · [Documentation Index](docs/README.md) · [Security Policy](SECURITY.md)
- **License**: Copyright (C) 2024–2026 **Zeke Gan** ([GitHub](https://github.com/ZekeGan)). Released under a custom source-available license: free to use, modify, and share; reselling unmodified or superficially modified copies requires written permission from the author. See [LICENSE](LICENSE) for full terms.
