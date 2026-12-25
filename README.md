<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/morph-mark-dark.svg">
    <img src="docs/brand/morph-mark-light.svg" alt="M:orph" width="96">
  </picture>
</p>

<p align="center">
  English · <a href="docs/guides/README.zh-TW.md">繁體中文</a> · <a href="docs/guides/README.zh-CN.md">简体中文</a> · <a href="docs/guides/README.ja.md">日本語</a>
</p>

**Browse your folders in a layout you like.**

M:orph is a Windows app for browsing folders of manga, novels, photos, music, videos, and games. You can add covers, tags, and ratings, and choose what each card shows.

<table>
  <tr>
    <td width="33%" align="center"><img src="docs/images/01-main-card.png" alt="Card view"><br><sub><b>Card view</b></sub></td>
    <td width="33%" align="center"><img src="docs/images/02-table.png" alt="Table view"><br><sub><b>Table view</b></sub></td>
    <td width="33%" align="center"><img src="docs/images/03-tree.png" alt="Tree view"><br><sub><b>Tree view</b></sub></td>
  </tr>
</table>

## Features

- **Three views**: Switch between cards, a table, and a folder tree at any time.
- **All works in one place**: If your folders are several levels deep, "All works" lists the works from every level together, so you don't have to open folders one by one.
- **Custom cards**: Design cards on a canvas with your own cover, title, tags, and rating, and change their position, size, and color. Games, books, music, and videos can each have their own layout.
- **Custom fields**: Add text, tag, single-choice, number, date, and URL fields, then sort and search by them.
- **Search**: Press `Ctrl+K` to search folder names, paths, and field values. Conditions work too: `score:>=4` finds everything whose `score` field is 4 or higher.
- **File overview**: See the files in the current folder and all its subfolders in one list, and filter them by type.
- **Import from websites**: Enter a title or paste a URL to get covers, authors, tags, and more. You can preview the result and pick what to import. Anything you filled in yourself is kept.

## What you can open

M:orph detects each folder's type automatically. You can also set it yourself.

### Manga and images

- Single-page, two-page, and webtoon modes, with a choice of reading direction. Your place is remembered.
- Opens CBZ, CBR, and CB7 files without unpacking them, and lets you go straight on to the next volume when you finish one.
- Images can be shown in a masonry layout, as thumbnails, or as a list. Open one to zoom in.

### Novels

- Reads TXT and EPUB with horizontal or vertical text. Font, text size, line spacing, and background color are adjustable.
- Has a table of contents, bookmarks, and full-text search.
- Detects Chinese, Japanese, and Korean text encodings, so fewer files open as garbled text.

### Music

- Music folders open as album pages, with titles, artists, and track order read from the files.
- Music and videos from different folders can share one play queue, which keeps playing while you browse.
- Podcast mode remembers your position in every episode.

### Videos

- For videos longer than 5 minutes, playback continues from where you stopped.
- Supports SRT, VTT, ASS, and SSA subtitles, plus text subtitles embedded in MKV and WebM. ASS and SSA are shown as plain text, without their styling or effects.
- Subtitle timing, size, and color are adjustable.

### Games

- Recognizes common engines such as Unity, Ren'Py, and RPG Maker. If a game isn't recognized, you can set the folder as a game yourself.
- Once you choose the launch file, you can start the game from its card or details page and M:orph records your play time. Play time isn't recorded for games started through Locale Emulator or Steam.
- Works with Locale Emulator for Japanese games and with a Flash player for Flash games. You need to install these programs separately.

## Demos

### Edit a card layout

Open the layout editor → drag a cover and fields onto the canvas → preview and save.

![Editing a card layout](docs/images/demo-editor.gif)

### Switch views

Card → Table → Tree, then select a folder to preview what's inside.

![Switching between the three views and previewing a folder](docs/images/demo-views.gif)

## Themes

Besides the default dark theme, there are two more to choose from.

<table>
  <tr>
    <td width="50%" align="center"><img src="docs/images/06-theme-glass.png" alt="Frosted glass theme"><br><sub><b>Frosted glass</b></sub></td>
    <td width="50%" align="center"><img src="docs/images/07-theme-paper.png" alt="Paper and ink theme"><br><sub><b>Paper and ink</b></sub></td>
  </tr>
</table>

## Getting started

1. Download the **installer** or the **portable version** from [GitHub Releases](https://github.com/ZekeGan/Morph_media-browser/releases). The installer doesn't need administrator rights. For the portable version, unzip it and run `Morph.exe`.
2. Click **New project** in the bottom-left corner and choose the folder you want to browse.
3. You can start browsing as soon as the project is created. To change how cards look, click **Layout** on the toolbar.

M:orph isn't code-signed yet, so Windows SmartScreen may show a warning the first time you run it. Click **More info → Run anyway**.

For detailed steps, backups, and restoring, see the [user guide](docs/guides/USER_GUIDE.md).

## File safety and privacy

- **Your files are left alone**: M:orph doesn't move, rename, or delete your original files and folders. When you add a project, it creates a hidden folder named `.morph` in every folder it scans, to store covers, tags, and other data.
- **Game files are protected**: For a folder recognized as a game, `.morph` is created only in the game's main folder and nothing is written to its subfolders. A game that isn't recognized is treated as an ordinary folder, so its subfolders get a `.morph` too. In that case, set the folder as a game yourself.
- **No automatic connections**: M:orph goes online only when you search a website, import data, test a website key, or check for a new version.
- **Your data moves with the folder**: Covers, tags, and ratings are stored in `.morph`. After moving a folder to another drive or computer, add it as a project again to pick up where you left off. Play time and your position in videos and podcasts stay on the current computer.

## System requirements and supported formats

- **System**: Windows x64 with WebView2, which is included in Windows 11. There are no macOS or Linux versions.
- **Interface languages**: English, Traditional Chinese, Simplified Chinese, Japanese, and Spanish.
- **Images**: JPG, PNG, GIF, WebP, BMP, and AVIF. HEIC, RAW, and TIFF aren't supported.
- **Documents and archives**: TXT, EPUB, PDF, Markdown, ZIP/CBZ, RAR/CBR, and 7z/CB7. Encrypted archives aren't supported.
- **Videos**: MP4 (H.264) or WebM is recommended. HEVC, AC3/DTS audio, and most MKV files may not play, but you can open them in an external player. Switching audio tracks isn't supported.

M:orph is for browsing files on your computer. It doesn't download works, sync with phones, stream, or convert videos.

### Websites you can import from

| Type | Websites |
| --- | --- |
| Manga and anime | AniList, Bangumi, MangaDex, MangaUpdates, Kitsu, nhentai, E-Hentai/ExHentai\*, Hitomi\* |
| Games and doujin works | Steam, VNDB, DLsite, SteamGridDB (key required), itch.io\*, BOOTH\* |
| Books and novels | Open Library, Google Books, Shōsetsuka ni Narō, Kakuyomu\* |
| Music, movies, and TV | MusicBrainz, Apple Music, Deezer, TMDB (key required) |
| Images and others | Wikimedia Commons, Wikidata, Pixiv\*, Danbooru\*, general web pages\* |

Websites marked \* need a URL. The others can also be searched by title. A website may stop working for a while when it changes its pages or limits traffic.

## License

M:orph is licensed under the [GNU GPL v3 or later](LICENSE), Copyright © 2024–2026 Zeke Gan. Official builds are free and published only on [GitHub Releases](https://github.com/ZekeGan/Morph_media-browser/releases).

- ✅ You can use, modify, and share it for free.
- ✅ If you distribute a modified version, you must publish its source code under the same license.
- ❌ The license doesn't cover the "M:orph" name and logo. See [TRADEMARK.md](TRADEMARK.md) and [NOTICE.md](NOTICE.md).

## Reporting issues

Report problems and suggestions on [GitHub Issues](https://github.com/ZekeGan/Morph_media-browser/issues). Include your M:orph version, Windows version, steps to reproduce the problem, and screenshots. Hide any private folder paths in the screenshots, and don't upload private collections or files you aren't allowed to share. Report security vulnerabilities privately, as described in [SECURITY.md](.github/SECURITY.md).

## Project status

The current version is **0.46.0-beta.1**. It is still in testing, so back up important data before you use it. The built-in backup covers only app settings and the data in `.morph`, not your media files.

The author plans the project and does the final review, and uses AI to help with development.

[Changelog](CHANGELOG.md) · [User guide](docs/guides/USER_GUIDE.md) · [Developer docs](docs/README.md)
