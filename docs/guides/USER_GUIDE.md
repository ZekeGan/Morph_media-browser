# M:orph User Guide

English · [繁體中文](USER_GUIDE.zh-TW.md) · [日本語](USER_GUIDE.ja.md)

New to M:orph? Start with the [Quick start](#quick-start), which takes about five minutes. You can come back to the other sections when you need them.

## Contents

- [Quick start](#quick-start)
- [Browsing folders](#browsing-folders)
- [Search](#search)
- [Editing folder information](#editing-folder-information)
- [Importing from websites](#importing-from-websites)
- [Custom layouts](#custom-layouts)
- [Manga and images](#manga-and-images)
- [Novels and documents](#novels-and-documents)
- [Music and podcasts](#music-and-podcasts)
- [Videos and subtitles](#videos-and-subtitles)
- [Games](#games)
- [Where your data is stored, and backups](#where-your-data-is-stored-and-backups)
- [Removing projects and clearing data](#removing-projects-and-clearing-data)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Troubleshooting and questions](#troubleshooting-and-questions)

## Quick start

### 1. Install

Download M:orph from [GitHub Releases](https://github.com/ZekeGan/Morph_media-browser/releases).

- **Installer**: Run it and follow the instructions. You don't need administrator rights.
- **Portable version**: Unzip it and run `Morph.exe`.

M:orph isn't code-signed yet, so Windows SmartScreen may show a warning the first time you run it. Click **More info → Run anyway**.

### 2. Create a project

In M:orph, each main folder you want to browse is a "project".

1. Click **New project** in the bottom-left corner.
2. Click **Choose folder** and select the folder that holds your collection.
3. Enter a project name, and choose a group if you want one.
4. Click **Create project**. M:orph starts scanning the folders inside.

<p align="center">
  <img src="../images/05-create-project.png" width="760" alt="New project window">
</p>

While scanning, M:orph creates a hidden folder named `.morph` in each folder to store covers, tags, and other data. It doesn't change your original files. See [Where your data is stored, and backups](#where-your-data-is-stored-and-backups) for details.

### 3. Browse

- **Click** a folder to open the details panel on the right and preview what's inside.
- **Double-click** a folder to go into it. If it is a single work, its full details page opens instead.

<p align="center">
  <img src="../images/01-main-card.png" width="760" alt="Card view with the details panel on the right">
</p>

### 4. Change how cards look

1. In card view, click **Layout** on the toolbar, then click the pencil icon to the left of **Default** to open the layout editor.
2. Drag what you want to show from the left side onto the canvas, such as an image, the folder name, or one of your own fields.
3. Click **Save**. The cards in your project now use the new layout.

That's all you need to get started.

## Browsing folders

### Choose what to show

The toolbar has three options:

| Option | What it shows |
| --- | --- |
| One level at a time | One folder level at a time, like File Explorer |
| All works | Works from every level in one list, skipping folders that only group other folders |
| File overview | All files in the current folder and its subfolders, which you can filter by type |

### Switch views

- **Card view** shows covers and information on cards, which makes it easy to find a work by its cover.
- **Table view** lists folders in a table, which makes it easy to compare ratings, dates, and other fields. Drag a column heading to move it, or hide columns you don't need.
- **Tree view** shows how your folders are organized. You can expand and collapse them, or switch to **Radial**. It is not available with **All works**; choose **One level at a time** first.

Use **View options** on the toolbar to set the number of cards per row, turn on the masonry layout, or choose the table's columns.

### Sort

Click the sort button on the toolbar to sort by folder name or by your fields. You can combine up to five conditions, for example rating from high to low, then date for works with the same rating.

### Group your projects

If you have many projects, create groups under **My groups** on the left and drag projects into them. Click the heart next to a project to add it to **Favorites**.

### Change a folder's type

M:orph groups folders into five types: games, books and comics, music, videos, and general. Each type has its own page.

If a folder has the wrong type, right-click it and choose the right one under **Change type**. To change several folders at once, select them with `Ctrl` or `Shift`, then choose **Set type…** at the top.

## Search

Press `Ctrl+K` and enter a folder name, path, or field value. The search covers the current project unless you switch it to all projects.

For more precise results, use this syntax:

| Search | Finds |
| --- | --- |
| `fantasy short` | Folders that match both "fantasy" and "short" |
| `fantasy ~ scifi` | Folders that match "fantasy" or "scifi" |
| `fantasy -long` | Folders that match "fantasy" but not "long" |
| `"moonlit garden"` | The exact phrase, including the space |
| `tags:fantasy` | Folders whose "tags" field contains "fantasy" |
| `rating:>=4` | Folders whose "rating" field is 4 or higher |
| `released:<2025-01-01` | Folders whose "released" field is before January 1, 2025 |
| `name:garden` | Folders whose name contains "garden" |

Before the colon, use the name of a field in your project. Number and date fields can be compared with `>`, `>=`, `<`, `<=`, and `=`.

To keep a search, click the **+** next to the search box, enter a name, and save it. You can then use it from **Saved searches**.

## Editing folder information

Select a folder and switch to **Settings** at the top of the details panel. You can also right-click a folder and choose **Folder settings**.

| Tab | What you can do |
| --- | --- |
| Data | Fill in fields and import data from websites |
| Type & layout | Set the folder type and see which layouts it uses |
| Image | Choose a cover, import images, and delete imported images |
| Game actions | Set the launch file and other buttons (game folders only) |
| Advanced | Mark the folder as a game or a tool, and restore or clear its information |

- After editing fields, click **Save** at the bottom. Changes to the type and cover are applied right away.
- If you see a note such as "1 to add" at the top, open it to see what's missing, for example information about the work, or a game's cover and launch file.
- If you haven't chosen a cover, M:orph uses an image in the folder or the cover embedded in a music file.
- If other projects also contain this folder, you can apply your changes to all of them (**Shared**) or only to the current one (**This project**).

## Importing from websites

1. In the folder settings, open the **Data** tab and click **Import from website…**.
2. Enter a title to search, or paste the URL of the work. For Steam games, you can also enter the App ID.
3. Choose the right work from the results to see a preview.
4. Select the fields and images you want, then click **Import selected data**.

A search covers only the websites that are selected. You can change the selection below the search box.

By default, only empty fields are filled in. To replace data you imported earlier with the website's current data, select **Update fields imported from websites**. Fields you edited yourself are kept.

If you edited an imported field, you can click the **Restore source value** icon next to it at any time to bring back the website's version.

### Supported websites

| Type | Search by title or paste a URL | URL only |
| --- | --- | --- |
| Manga and anime | AniList, Bangumi, MangaDex, MangaUpdates, Kitsu, nhentai | E-Hentai, ExHentai, Hitomi |
| Games and doujin works | Steam, VNDB, DLsite, SteamGridDB | itch.io, BOOTH |
| Books and novels | Open Library, Google Books, Shōsetsuka ni Narō | Kakuyomu |
| Music, movies, and TV | MusicBrainz, Apple Music, Deezer, TMDB | |
| Images and others | Wikimedia Commons, Wikidata | Pixiv, Danbooru, general web pages |

Some of these websites contain adult content. A website may stop working for a while when it changes its pages or limits traffic.

### Set up website keys

TMDB and SteamGridDB work only with your own key. Bangumi, Danbooru, and Google Books work without one, but Google Books searches fail more often, and Bangumi needs a key for adult works.

1. Click the gear icon in the top-right corner to open **Application settings**.
2. Open the **Website keys** tab and click **How to get one** to see the steps.
3. Paste the key and click **Save and test**.

Keys are encrypted, stored only on this computer, and never included in backups.

### Choose a preferred language

Under **Application settings → Appearance & language**, use **Languages for online sources** to choose which language to prefer for titles and descriptions.

## Custom layouts

### Use the layout editor

Click **Layout** on the toolbar, then click the pencil icon to the left of the layout you want to edit.

<p align="center">
  <img src="../images/04-editor.png" width="760" alt="Layout editor with items on the left, the canvas in the middle, and settings on the right">
</p>

- **Left**: everything you can add, including folder information, your own fields, and components such as game buttons.
- **Middle**: the canvas. Drag a component to move it, or drag its corners to resize it.
- **Right**: settings for the selected component. **Content** changes the field and how it is shown. **Style** changes text size, color, borders, and more.

The canvas previews your real folders. Switch between folders at the top to check that shorter and longer content both fit. Components with cut-off content have an orange outline, and selecting one lets you fix it quickly.

If you'd rather not start from scratch, apply one of the templates in the layout menu at the top: **Large cover minimal**, **Full details**, or **Compact list**.

### Add a field

Click the **+** next to **Your fields**, enter a name, and choose what the field is for:

| Type | Good for |
| --- | --- |
| Text | Titles, authors, notes |
| Several values | Tags such as genres and characters |
| Single choice | Statuses such as "Reading" and "Finished" |
| Number | Ratings and episode counts, which can be shown as stars or a progress bar |
| Date | Release dates, with a time if you need it |
| Yes / No | Whether you own something |
| URL | Official websites |

Drag the new field onto the canvas and save the layout. Then fill in the field in each folder's settings.

### Combine fields into a group

When you import from several websites, each website's title is stored in its own field, such as "Steam title" and "DLsite title". Drag one field onto another to combine them into a group. Once the group is in your layout, the card shows the first field in the group that has a value.

### Show something only when it applies

In a component's settings, use **Visibility** to show it **When set** (only when the field has a value), or choose **Custom** to add your own conditions. For example, you can show a "Recommended" label only when the rating is above 4.

### Use different layouts for different folders

Click **Layout → Layout configuration…** to set the layouts for cards and details pages. If more than one setting applies to a folder, M:orph uses the first one in this order:

1. The layout chosen for that folder
2. The layout for its type, such as games or music
3. The layout for its folder level (for cards, this applies only to folders that group other folders)
4. The default layout

## Manga and images

- Click any image to open the reader. If you've already started a manga, click **Continue reading**.
- CBZ, CBR, and CB7 files in a folder are shown as a list, and your place in each one is remembered. When you finish one, you can go straight to the next.
- The reader has single-page, two-page, and webtoon modes. Pages run right to left by default, which you can change in **Reading settings**.
- If the wrong pages are paired in two-page mode, turn on **First page standalone** in **Reading settings**.
- Click the left or right side of the page to turn it. Use the mouse wheel to zoom in and out, and drag to move around an enlarged page. In webtoon mode, the wheel scrolls down the pages.
- Press `F` for immersive reading, which fills the screen and hides the toolbar. Right-click the page to show the toolbar, or press `Esc` to leave.

Ordinary images can be shown in a masonry layout, as thumbnails, or as a list. To include images from subfolders, turn on **Include subfolders** in **View options**.

## Novels and documents

- M:orph reads TXT and EPUB novels and remembers your place in every book.
- Click **Aa** to choose horizontal or vertical text, pages or scrolling, the font, text size, line spacing, and background color.
- Open the contents panel in the top-left corner to change chapters, see your bookmarks, or search the full text. To bookmark your current place, click **Add bookmark** or press `B`.
- For TXT files, the text encoding is detected automatically, and the table of contents is built from the chapter headings.

You can also open PDF and Markdown files. If a folder's Markdown files are numbered by chapter, such as `ch001.md` and `ch002.md`, M:orph treats them as one novel.

## Music and podcasts

### Play music

A music folder opens as an album page. Clicking **Play all**, **Shuffle**, or any track puts the whole album in the play queue and replaces what was there. If you didn't mean to replace the queue, click **Undo** within 8 seconds.

To keep the current queue, right-click a file and choose **Add to play queue**. A queue can hold files from different projects.

Music and videos each have their own player and queue, and only one of them plays at a time. If you open a video while music is playing, the music pauses and moves to the bar at the bottom. It picks up again when you close the video.

The player can be full size, a mini player, or a bar at the bottom of the window. Switching between them doesn't interrupt playback, and M:orph remembers the size you used last. The media keys on your keyboard or headphones also work. The queue isn't kept after you close M:orph.

### Play order and the queue

Two buttons sit beside the playback controls. When a video is in the full-size player, they are above the play queue instead.

- **Shuffle order**: mixes what has not played yet. Click it again to go back to the original order.
- **When it ends**: chooses what happens next. Each click moves to the next choice: stop, play next, repeat all, repeat this one. It starts on play next.

The queue button on the player shows the play queue. Click an item to play it, drag items to reorder them, or remove one. This works in all three player sizes. To empty the whole queue, use **Clear queue** in the full-size player.

### Podcast mode

Turn on **Show as podcast** in a music folder to list the episodes by date and remember your position in each one. Click **Continue** to pick up where you left off.

## Videos and subtitles

For videos longer than 5 minutes, M:orph remembers your position. When you open the video again, it continues from there, or you can choose **Start over**.

### Load subtitles

SRT, VTT, ASS, and SSA subtitles are supported. You can:

- Drag a subtitle file onto the player.
- Choose a subtitle file from the folder under **More playback settings**.
- Choose subtitles embedded in an MKV or WebM video.

If a subtitle file is in the same folder as the video and has the same name, it loads automatically. The name can end with a language, such as `video.en.srt`.

### Adjust subtitles

Under **More playback settings**, you can change the subtitles' timing, text encoding, size, color, and position. If they appear before the speech, move them later. If they appear after it, move them earlier. Click **Save** to use the same settings the next time you play that video.

ASS and SSA subtitles are shown as plain text, without their styling or effects.

### If a video doesn't play

MP4 (H.264) and WebM work best. If a video doesn't play, or plays without sound, M:orph may not support its encoding. Click **Open in external player** instead.

You can choose the external player under **Application settings → External tools**. If you haven't chosen one, your default player is used.

## Games

### Confirm game folders

M:orph recognizes games by the files in a folder. If you see "Candidate game — not confirmed", choose **Confirm as a game** or **Not a game**.

Folders recognized as games are protected: M:orph doesn't list their subfolders or write anything to them. If a game isn't recognized, change its folder type to **Games**. Do this one folder at a time, because setting the type for several folders at once doesn't turn on this protection.

### Set the launch file

1. Open the game's folder settings and go to the **Game actions** tab.
2. Next to the launch action, click **Choose file** and select the game's program.
3. Click **Test launch** to check that the game starts.

You can now start the game from its details page. To start it from a card, add the **Launch game** component in the layout editor.

On the **Game actions** tab, you can also:

- Enter launch arguments under **Advanced**.
- Add buttons that open a folder, URL, shortcut, or manual.
- Click the eye icons to show buttons for **Start with Steam**, **Open save folder**, or the game's store page. If M:orph can't find where the game saves, you can choose the folder yourself.

### Japanese games and Flash games

These games need another program. Install it first, then choose its location under **Application settings → External tools**.

- **Locale Emulator**: Choose `LEProc.exe`. Then, under **Advanced** for the game's launch action, set **Start with Locale Emulator** to **Japanese (default)**.
- **Flash player**: Choose a player that opens `.swf` files, then set the `.swf` file as the game's launch file.

### Play time

M:orph records play time for games you start directly from it, and updates the total when the game ends. Play time isn't recorded if:

- The game was started through Locale Emulator, Steam, a shortcut, or another app you chose.
- You close M:orph before the game ends.

## Where your data is stored, and backups

### Where your data is stored

| Location | What it holds | When you move the folder |
| --- | --- | --- |
| `.morph` in each folder | Fields, tags, ratings, covers, layouts, and your place in manga and novels | Moves with the folder |
| `%APPDATA%\morph` on this computer | Project list, groups, theme, play time, website keys, and backups | Stays on this computer |
| `%LOCALAPPDATA%\io.github.zekegan.morph` on this computer | Your position in videos and podcasts, and custom shortcuts | Stays on this computer |

Don't delete these two folders on your computer. You would lose your play time, playback positions, website keys, backups, and other data.

### Back up

Go to **Application settings → Backup & restore** and click **Create backup**. Backups are kept on this computer, so it's a good idea to click **Export** and save a copy to another drive.

| Included | Not included |
| --- | --- |
| Groups, favorites, theme, language, and similar settings | Your original manga, music, videos, games, and other files |
| Fields, layouts, covers, and folder information from all projects | Play time and your position in videos and podcasts |
| Imported subtitles | Custom shortcuts, website keys, and the locations of external tools |

### Restore

1. Click **Restore** next to a backup in the list, or click **Restore from a folder** and choose a backup you exported.
2. Select what you want to restore. If a project's folder can't be found, click **Choose new location**.
3. Click **Restore ticked items**.

Folders that already have information keep it, and the backup doesn't overwrite it. If you chose to restore settings, your groups, theme, and similar settings are replaced with those in the backup. You can click **Back to before the restore** to undo this.

### Move to another drive or computer

1. Move your whole collection folder, and make sure the `.morph` folders inside it move too.
2. On the same computer, click the problem count in the bottom-right corner, then click **Relink project**. In the **New project** window that opens, choose the new location and click **Bring back the project**.
3. On another computer, click **New project**, choose the folder, and click **Bring back the project**.

If you copied your collection and the original folder is still on the same computer, first remove the old project from the list. Then click **New project**, choose the new location, and click **Bring back the project**.

Groups, themes, and similar settings aren't stored in `.morph`. Use a backup to move them.

## Removing projects and clearing data

Open a project's menu and choose **Project settings** to see two ways to remove it. Neither one deletes your original files.

- **Remove from list** only takes the project off the list. Everything in `.morph` is kept, and you can add the project again later.
- **Delete this project's info…** deletes data that M:orph created. You can delete only this project's settings, or clear everything M:orph created in the project's folders. You can check the list of files first. If you clear everything, M:orph makes a backup before deleting.

To clear the data of a single folder, open the **Advanced** tab in its folder settings and choose **Clear folder…**.

## Keyboard shortcuts

Press `F1` to see every shortcut and change most of them. These are the ones you'll use most.

### Browsing

| Keys | Action |
| --- | --- |
| `Ctrl+K` | Search |
| `F5` | Refresh |
| `Alt+←` / `Alt+→` | Back / forward |
| `Alt+↑` | Go up one folder |
| `Ctrl+1` / `Ctrl+2` / `Ctrl+3` / `Ctrl+4` | Card / table / tree / file overview |
| `Ctrl+B` / `Ctrl+I` | Show or hide the project sidebar / details panel |
| `Ctrl+E` | Open in File Explorer |
| `Alt+Enter` | Open folder settings |

### Playback

| Keys | Action |
| --- | --- |
| `Space` or `K` | Play or pause |
| `←` / `→` | Back / forward 5 seconds |
| `J` / `L` | Back / forward 10 seconds, also for music |
| `↑` / `↓` | Volume up / down, also for music |
| `Shift+P` / `Shift+N` | Previous / next |
| `M` / `C` / `F` | Mute / subtitles / full screen for videos |

### Reading

| Keys | Action |
| --- | --- |
| `←` / `→` | Turn the page, following the reading direction |
| `Space` | Move down a little at a time, then go to the next page |
| `↑` / `↓` | Move an enlarged page up / down |
| `F` | Immersive reading |
| `D` / `V` | Switch between one and two pages / webtoon mode, for manga |
| `G` | Go to a page in manga or images |
| `Q` | Show or hide the queue in manga or images |
| `+` / `-` | Zoom in / out (or use the mouse wheel) |
| `R` | Reset the zoom |
| `Ctrl+F` | Search the full text of a novel |
| `B` | Bookmark your place in a novel |

### Layout editor

| Keys | Action |
| --- | --- |
| `Ctrl+S` | Save |
| `Ctrl+Z` / `Ctrl+Y` | Undo / redo |
| `Ctrl+D` / `Delete` | Duplicate / remove a component |

## Troubleshooting and questions

### New files don't appear

Click **Refresh** in the top-right corner or press `F5`. If the files still don't appear, check that they aren't hidden in Windows or inside a protected game folder.

### The bottom-right corner shows problems or pending items

Click it to open **Issues and recovery**, which lists each item and how to deal with it. Common ones are:

- **Project location lost**: The project's folder was moved or renamed. Click **Relink project**, and see [Move to another drive or computer](#move-to-another-drive-or-computer) for the steps.
- **Duplicate folder ID**: This usually happens after copying a whole folder. Click **Assign new ID** so the two folders are tracked separately.
- **Damaged folder info**: Click **Restore backup** to go back to the last valid data.
- **Games to confirm**: Confirm whether the folder is a game.

### Novels or subtitles show garbled text

The encoding of novels is detected automatically. For subtitles, change **Text encoding** under **More playback settings** in the player.

### Data can't be imported from a website

Check that the website opens in your browser, and try again later. If the website needs a key, test it again under **Application settings → Website keys**.

### Can I go back to an older version?

If you have ever imported ASS or SSA subtitles, don't go back to 0.44 or earlier. Those versions can't read the information of the folders you imported them into.

### How do I check for a new version?

Go to **Application settings → Appearance & language** and click **Check for a new version**. M:orph never checks on its own, and it doesn't download or install updates.

### How do I report a problem?

Open an issue on [GitHub Issues](https://github.com/ZekeGan/Morph_media-browser/issues) with a description of the problem, the steps to reproduce it, your M:orph version, and your Windows version.

You can also attach the error log from **Application settings → Backup & restore**. It may contain folder names, so check it before you share it. Report security vulnerabilities privately, as described in [SECURITY.md](../../.github/SECURITY.md).
