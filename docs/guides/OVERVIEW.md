# M:orph overview for contributors

[繁體中文索引](../README.md) · English

M:orph (Media Browser) is a Windows-first desktop app (Electron + React + Vite, pnpm) for browsing folders of media, manga and games as cards, tables or a tree. It is human-led and AI-built; the working rules live in [CLAUDE](../../CLAUDE.md), and most design documents are written in Traditional Chinese.

## Principles

- **View only.** It never moves, renames or deletes original files just for browsing.
- **Portable records are the source of truth.** Each managed folder keeps a `.morph/folder.json` (legacy `.media-viewer/` is read seamlessly and upgraded on write); the SQLite search index is a rebuildable copy. See [DATA_FORMAT](../architecture/DATA_FORMAT.md).
- **Data and appearance are separate.** Projects define a card layout once; folders only carry data.
- **Game roots are protected.** No records are created inside a detected game.
- **Strict Electron boundary.** `contextIsolation` and sandbox are on, `nodeIntegration` is off (Beta versions run without the Chromium process sandbox, see decision C-149); only `main` touches the file system.

## Where things are

The data flow and the process boundary are drawn in [ARCHITECTURE](../architecture/ARCHITECTURE.md#資料流與邊界).

| Area | Entry points |
| --- | --- |
| Main process, IPC, file access | `src/electron/main.ts`, `src/electron/preload.ts`, `src/backend/library.ts`, `src/backend/explorer.ts` |
| Shared contracts and validation | `src/shared/model.ts`, `src/shared/explorer.ts`, `src/shared/workspace.ts` |
| UI | `src/ui/App.tsx`, `src/ui/browse/BrowseWorkspace.tsx`, `src/ui/editor/Editor.tsx` |

Module responsibilities: [ARCHITECTURE](../architecture/ARCHITECTURE.md#按問題找入口). Decisions and what superseded what: [DECISIONS](../DECISIONS.md). End-user documentation: [User guide](USER_GUIDE.md).

## Commands

`pnpm dev`, `pnpm build`, `pnpm typecheck`, `pnpm test` (data tests), `pnpm test:ui:smoke` (core UI flows), `pnpm format:check`. Details: [IMPLEMENTATION](../architecture/IMPLEMENTATION.md).

## Naming

The product name is M:orph, with hidden `.morph` folders and `%APPDATA%\morph` (legacy `.media-viewer` paths migrate automatically, R-587); internal JSON `kind` values and custom drag MIME types keep `media-viewer` for data compatibility.
