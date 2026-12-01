# M:orph User Guide

English · [繁體中文](USER_GUIDE.zh-TW.md) · [日本語](USER_GUIDE.ja.md)

This guide is split into two parts: a **5-minute quick start** to set up your first project, browse, and customize cards, followed by **collapsible feature references** you can expand whenever needed. UI labels follow the app's five supported languages (shown in English here).

---

## Part 1: 5-Minute Quick Start

### Step 1: Install & Understand Where Data Lives
Download a build from [GitHub Releases](https://github.com/ZekeGan/Morph_media-browser/releases) (**Portable** runs on double-click; **Installer** installs for the current user without admin rights. If Windows SmartScreen warns on first launch, click **More info → Run anyway**).

- **Your original files are never moved, renamed, or deleted.**
- Each folder's covers, tags, and fields are stored in a hidden `.morph` directory inside that folder (travels with your folder; legacy `.media-viewer` folders are read seamlessly and upgraded automatically on write).
- App settings and the rebuildable SQLite search index live in `%APPDATA%\morph`.

### Step 2: Create Your First Project
1. Click **New project** at the bottom of the left sidebar.
2. Click **Choose folder** to pick your collection root, set a project name, scan depth, and group, then click **Create**.
3. If the folder already contains `.morph` (or legacy `.media-viewer`) records—for example, after moving drives or removing a project earlier—M:orph offers to **reconnect the existing project** with all your data intact.

<p align="center">
  <img src="../images/05-create-project.png" width="760" alt="Create project dialog">
</p>

### Step 3: Browse, Preview & Search
- **Three views + File Overview**: Switch between **Card** (including masonry), **Table** (draggable/toggleable columns), **Tree**, or a flat **File Overview** from the toolbar.
- **Single-click vs. double-click**: **Single-click** a folder to preview its details and contents in the right panel (click a card's top-right type badge to reopen the panel when closed); **double-click** to enter a subfolder or open full-width details.
- **Batch tagging**: Multi-select folders to assign their folder type in one step from the top batch bar.
- **Quick Search (`Ctrl+K`)**: Space = AND, `~` = OR, `-` = exclude, quotes for multi-word terms (e.g. `folder_name:"My Folder"`), plus numeric/date comparisons and saved searches.

<table>
  <tr>
    <td align="center"><img src="../images/01-main-card.png" alt="Card mode main window"><br>Card mode</td>
    <td align="center"><img src="../images/08-narrow.png" alt="900px narrow window"><br>900px narrow window</td>
  </tr>
</table>

### Step 4: Design Your Own Card Layout
1. Open the layout menu on the toolbar → **Edit current layout** (or **Layout settings…** to manage multiple layouts and starter presets).
2. Drag **folder info** (cover, name, system info), **your fields** (click **+ New field** to add custom ones), or **layout/media buttons** onto the canvas.
3. Click any component to adjust its **Content** (data source, hide when empty, visibility rules) and **Style** (typography, colors, borders, image bleed) in the right inspector; `Ctrl+D` duplicates, `Delete` removes.
4. **Fallback Field Groups**: Drag one field onto another to create a fallback group (e.g., `Steam Title → DLsite Title → Manual Title`) so cards automatically show the first available value.
5. Switch preview folders from the toolbar to verify real data without truncation, then click **Save**.

<p align="center">
  <img src="../images/04-editor.png" width="760" alt="Visual layout editor">
</p>

---

## Part 2: Feature Reference (Expand as Needed)

<details>
<summary><strong>1. Folder Metadata & Smart Website Import</strong></summary>

Open **Folder Settings** for any folder. A compact **Still to add** bar at the top highlights missing items (cover, launch target, website info) so you can jump straight to them:

- **Data tab**: Switch between **Shared across projects** and **This project only** when folders overlap across projects; unsaved edits show a sticky Save/Discard bar at the bottom.
- **Import from website**: Search by keyword or paste a work URL (or Steam App ID) to preview and selectively import fields from **Steam, DLsite, VNDB, Bangumi, AniList, E-Hentai / ExHentai, Hitomi, Pixiv, MusicBrainz, Open Library, and Wikimedia Commons** (connects only on demand; some sources contain adult content). Imported values can be edited inline and restored to the source value at any time.
- **Images tab**: Pick, import, or delete saved images (inline two-step confirmation; never touches original files). When unset, image slots fall back to the folder cover or N-th image.
- **Type & Layout tab**: Override the detected folder type (applied immediately) and view or configure card and detail layouts.
- **Advanced tab**: Manage game/tool scan protection, recover folder records, inspect/copy raw JSON, and safely preview/clear M:orph info.

</details>

<details>
<summary><strong>2. Built-in Readers, Players & Game Launching</strong></summary>

- **Manga & Images**: Album masonry view, full-screen image viewer, and manga reader (single/spread pages, right-to-left, webtoon scroll, direct CBZ/CBR/ZIP/7z reading, automatic page resume).
- **Novel Reader**: TXT and EPUB support with horizontal/vertical text, table of contents, bookmarks, and in-book search.
- **Music & Albums**: Music folders open as album pages (cover, tracklist, play/shuffle) connected to the persistent **global player bar** and cross-project queue (with an 8-second undo toast when replacing a queue).
- **Video Player**: Supports resume, SRT/VTT, embedded, and image subtitles; if a codec isn't supported by the browser, click **Open in external player**.
- **PDF & Documents**: View PDF, Markdown, and plain-text files directly inside M:orph.
- **Game Management**: Detected game roots are automatically protected (no writes inside the game directory). Bind EXE targets (with launch arguments), folders, URLs, or `.lnk` shortcuts (including Locale Emulator) in **Game Actions**, and configure `LEProc.exe`, Flash Player, and external video players under **Application Settings → External tools**.

</details>

<details>
<summary><strong>3. Project Settings, App Settings, Backups & Recovery</strong></summary>

- **Project Settings** (sidebar project menu → **Project settings**): Compact single-page dialog with inline rename (Enter to save), copy-path and open-folder quick actions, and a 3-card overview (tracked folders, excluded folders, custom fields). At the bottom, choose **Remove from list** (keeps all `.morph` records) or **Delete this project's info…** (reassurance strip, two scope selection cards, collapsible relative-path file list, and automatic backup before removal—original files are never touched).
- **Application Settings** (top-right gear icon):
  - **Appearance & Language**: Switch between Dark, Frosted Glass, and Warm Paper themes and five UI languages (applied immediately), plus customize preferred metadata source languages.
  - **External Tools & Site Keys**: Configure Locale Emulator, Flash/video player paths, and optional local-only website API keys.
  - **Backup & Restore**: **Create backup** packages your settings and project records (never copies original media), with selective restore, export/import across computers, one-click **Undo restore**, and inline two-step backup deletion.
- **Problems & Recovery** (bottom status bar **N pending** / **No problems**): Central view for missing project roots, duplicate folder IDs, damaged records (restore from backup), paused folders, pending game confirmations (with detected engine & clues), and game protection notes, plus a pinned **Rescan** action.

</details>

<details>
<summary><strong>4. Frequently Asked Questions</strong></summary>

- **Windows SmartScreen blocks launch?** Beta builds are currently unsigned—click **More info → Run anyway**.
- **If I move a folder to another drive, is my data kept?** Yes. Keep the hidden `.morph` (or legacy `.media-viewer`) folder with it and reconnect the folder when creating a project at the new path.
- **A video won't play?** The file may be damaged or use an unsupported codec—click **Open in external player** to hand it off to your system or configured player.
- **How do I report bugs or security issues?** Open a GitHub Issue for general bugs; for security vulnerabilities, follow [SECURITY.md](../../SECURITY.md).

</details>
