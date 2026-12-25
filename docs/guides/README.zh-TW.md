<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../brand/morph-mark-dark.svg">
    <img src="../brand/morph-mark-light.svg" alt="M:orph" width="96">
  </picture>
</p>

<p align="center">
  <a href="../../README.md">English</a> · 繁體中文 · <a href="README.zh-CN.md">简体中文</a> · <a href="README.ja.md">日本語</a>
</p>

**用自己喜歡的版面瀏覽資料夾。**

M:orph 是一款 Windows 軟體，適合用來瀏覽漫畫、小說、相簿、音樂、影片和遊戲的資料夾。你可以為它們加上封面、標籤和評分，並自訂每張卡片要顯示的內容。

<table>
  <tr>
    <td width="33%" align="center"><img src="../images/01-main-card.png" alt="卡片檢視"><br><sub><b>卡片檢視</b></sub></td>
    <td width="33%" align="center"><img src="../images/02-table.png" alt="表格檢視"><br><sub><b>表格檢視</b></sub></td>
    <td width="33%" align="center"><img src="../images/03-tree.png" alt="樹狀圖檢視"><br><sub><b>樹狀圖檢視</b></sub></td>
  </tr>
</table>

截圖是英文介面，程式的語言可以在設定中切換成繁體中文。

## 功能

- **三種檢視方式**：提供卡片檢視、表格檢視和樹狀圖檢視，可以隨時切換。
- **集中顯示所有作品**：如果資料夾分了很多層，可以切換到「所有作品」，把不同層的作品列在一起，不需要一層一層點開。
- **自訂卡片**：在畫布上自由編輯卡片，加入自己的封面、標題、標籤和評分，並調整位置、大小和顏色。遊戲、書籍、音樂和影片可以分別使用不同的版面。
- **自訂欄位**：可以新增文字、標籤、單選、數字、日期和網址等欄位，並用這些欄位排序和搜尋。
- **快速搜尋**：按 `Ctrl+K` 即可搜尋資料夾名稱、路徑和欄位內容，也支援條件搜尋。例如輸入 `score:>=4`，可以找出 `score` 欄位為 4 分以上的作品。
- **檔案總覽**：集中顯示目前資料夾和所有子資料夾裡的檔案，並可依檔案類型篩選。
- **從網站匯入資料**：輸入作品名稱或貼上網址，即可取得封面、作者、標籤等資料。匯入前可以先預覽，再選擇需要的項目，不會覆蓋你自己填寫的內容。

## 支援的內容

M:orph 會自動判斷資料夾的類型，你也可以手動指定。

### 漫畫與圖片

- 支援單頁、雙頁和條漫模式，可以設定閱讀方向，並會記住閱讀進度。
- 可以直接開啟 CBZ、CBR 和 CB7 漫畫檔，不需要先解壓縮，看完一本後可以接著看下一本。
- 圖片可以用瀑布流、縮圖或列表顯示，開啟後可以放大查看細節。

### 小說

- 支援 TXT 和 EPUB，可以選擇橫排或直排，並調整字型、文字大小、行距和背景顏色。
- 提供目錄、書籤和全文搜尋功能。
- 自動偵測中文、日文和韓文的文字編碼，減少亂碼問題。

### 音樂

- 音樂資料夾會以專輯頁面顯示，並自動讀取曲名、演出者和曲目順序。
- 可以將不同資料夾的音樂和影片加入同一個播放佇列，瀏覽其他資料夾時不會中斷播放。
- 提供 Podcast 模式，會記住每一集的播放進度。

### 影片

- 影片長度超過 5 分鐘時，會自動記住觀看進度，下次開啟就能從上次的位置繼續播放。
- 支援 SRT、VTT、ASS 和 SSA 字幕，以及 MKV 和 WebM 的內嵌文字字幕。ASS 和 SSA 只會顯示文字，不支援特效。
- 可以調整字幕的時間、大小和顏色。

### 遊戲

- 可以辨識 Unity、Ren'Py、RPG Maker 等常見的遊戲引擎。如果沒有辨識出來，也可以手動將資料夾設為遊戲。
- 設定啟動檔後，可以直接從卡片或詳情頁啟動遊戲，並記錄遊玩時間。透過 Locale Emulator 或 Steam 啟動時，不會記錄遊玩時間。
- 可以搭配 Locale Emulator 啟動日文遊戲，或搭配 Flash 播放器開啟 Flash 遊戲。這些程式需要自行安裝。

## 操作示範

### 編輯卡片版面

開啟版面編輯器 → 拖曳封面和欄位到畫布 → 預覽並儲存。

![編輯卡片版面的操作示範](../images/demo-editor.gif)

### 切換檢視方式

卡片檢視 → 表格檢視 → 樹狀圖檢視，點選資料夾即可預覽內容。

![切換三種檢視方式並預覽資料夾內容](../images/demo-views.gif)

## 介面主題

除了預設的深色主題，還有兩種主題可以選擇。

<table>
  <tr>
    <td width="50%" align="center"><img src="../images/06-theme-glass.png" alt="霧白玻璃主題"><br><sub><b>霧白玻璃</b></sub></td>
    <td width="50%" align="center"><img src="../images/07-theme-paper.png" alt="暖紙墨橘主題"><br><sub><b>暖紙墨橘</b></sub></td>
  </tr>
</table>

## 開始使用

1. 到 [GitHub Releases](https://github.com/ZekeGan/Morph_media-browser/releases) 下載**安裝版**或**免安裝版**。安裝版不需要系統管理員權限，免安裝版解壓縮後執行 `Morph.exe` 即可使用。
2. 點選左下角的「新增專案」，選擇要瀏覽的資料夾。
3. 建立完成後就可以開始瀏覽。如果想修改卡片外觀，請點選工具列的「版面」。

程式目前沒有數位簽章，第一次執行時可能會出現 Windows SmartScreen 警告，請點選「其他資訊 → 仍要執行」。

詳細的操作步驟、備份和還原方式，請參考[使用指南](USER_GUIDE.zh-TW.md)。

## 檔案安全與隱私

- **不會更動你的檔案**：M:orph 不會搬移、重新命名或刪除你原本的檔案和資料夾。新增專案後，程式會在掃描到的每個資料夾裡建立一個名為 `.morph` 的隱藏資料夾，用來儲存封面和標籤等資料。
- **保護遊戲檔案**：辨識為遊戲的資料夾，只會在最外層建立 `.morph`，不會在裡面的子資料夾寫入任何資料。沒有辨識出來的遊戲會被當成一般資料夾，子資料夾裡也會建立 `.morph`，建議手動將它設為遊戲。
- **不會自動連線**：只有在你搜尋網站、匯入資料、測試金鑰或檢查新版本時，程式才會連線到網路。
- **資料可以帶著走**：封面、標籤和評分都存在 `.morph` 裡，將資料夾移到其他硬碟或電腦後，重新新增專案就能繼續使用。遊玩時間、影片觀看進度和 Podcast 播放進度只存在目前這台電腦。

## 支援範圍

- **作業系統**：Windows x64，需要 WebView2（Windows 11 已內建）。目前沒有 macOS 和 Linux 版本。
- **介面語言**：繁體中文、簡體中文、英文、日文和西班牙文。
- **圖片**：JPG、PNG、GIF、WebP、BMP、AVIF。不支援 HEIC、RAW 和 TIFF。
- **文件與壓縮檔**：TXT、EPUB、PDF、Markdown、ZIP／CBZ、RAR／CBR、7z／CB7。不支援加密的壓縮檔。
- **影片**：建議使用 MP4（H.264）或 WebM。HEVC、AC3／DTS 音訊和多數 MKV 檔案可能無法播放，可以改用外部播放器開啟。不支援切換音軌。

M:orph 是本機瀏覽工具，不提供下載作品、手機同步、串流或影片轉檔功能。

### 支援匯入的網站

| 類型 | 網站 |
| --- | --- |
| 漫畫、動畫 | AniList、Bangumi、MangaDex、MangaUpdates、Kitsu、nhentai、E-Hentai／ExHentai＊、Hitomi＊ |
| 遊戲、同人作品 | Steam、VNDB、DLsite、SteamGridDB（需要金鑰）、itch.io＊、BOOTH＊ |
| 書籍、小說 | Open Library、Google Books、小説家になろう、カクヨム＊ |
| 音樂、影視 | MusicBrainz、Apple Music、Deezer、TMDB（需要金鑰） |
| 圖片、其他 | Wikimedia Commons、Wikidata、Pixiv＊、Danbooru＊、一般網頁＊ |

標示＊的網站只能用網址匯入，其他網站也可以用名稱搜尋。網站改版或限制流量時，可能會暫時無法使用。

## 授權

本專案採用 [GNU GPL v3 或更新版本](../../LICENSE)授權，Copyright © 2024–2026 Zeke Gan。官方版本免費提供，並且只在 [GitHub Releases](https://github.com/ZekeGan/Morph_media-browser/releases) 發布。

- ✅ 可以免費使用、修改和分享。
- ✅ 如果要散布修改後的版本，必須以相同授權公開原始碼。
- ❌ 授權範圍不包含「M:orph」的名稱和標誌，詳情請參考 [TRADEMARK.md](../../TRADEMARK.md) 和 [NOTICE.md](../../NOTICE.md)。

## 回報問題

如果遇到問題或有任何建議，歡迎到 [GitHub Issues](https://github.com/ZekeGan/Morph_media-browser/issues) 回報，並附上 M:orph 版本、Windows 版本、重現步驟和截圖。截圖中如果有私人的資料夾路徑，請先遮住，也不要上傳私人收藏或未經授權的檔案。安全性漏洞請依照 [SECURITY.md](../../.github/SECURITY.md) 的說明私下回報。

## 專案狀態

目前版本為 **0.45.0-beta.1**，仍在測試階段，建議使用前先備份重要資料。內建的備份功能只會備份程式設定和 `.morph` 裡的資料，不包含媒體檔案。

本專案由作者負責規劃和驗收，並使用 AI 協助開發。

[更新紀錄](../../CHANGELOG.md) · [使用指南](USER_GUIDE.zh-TW.md) · [開發文件](../README.md)
