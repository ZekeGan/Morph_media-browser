<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../brand/morph-mark-dark.svg">
    <img src="../brand/morph-mark-light.svg" alt="M:orph" width="96">
  </picture>
</p>

<p align="center">
  <a href="../../README.md">English</a> · 繁體中文 · <a href="README.zh-CN.md">简体中文</a> · <a href="README.ja.md">日本語</a>
</p>

**不用搬動本機檔案，用自己順眼的版面逛資料夾。**

M:orph 是 Windows 上的本機資料夾瀏覽器。漫畫、小說、相簿、音樂、影片和遊戲都留在原本的資料夾，你可以替它們補上封面、標籤和評分，再決定每張卡片要顯示什麼。

## 功能

- **三種檢視。** 卡片、表格和樹狀圖可以隨時切換。資料夾分很多層時，切到「所有作品」就會略過分類用的資料夾，直接列出每部作品。
- **自己排卡片。** 把封面、標題、標籤和評分拖進畫布，畫布上顯示的就是你資料夾的內容。遊戲、書籍、音樂和影片可以各用一套版面。
- **自訂欄位。** 可以加文字、標籤、單選、數字、日期、是／否和網址欄位，拿來排序或搜尋。
- **搜尋。** 按 `Ctrl+K` 可以找名稱、路徑和欄位內容，也能寫條件。假設你有一個叫 `score` 的欄位，`score:>=4` 就是找 4 分以上的作品。
- **列出所有檔案。** 「檔案總覽」會把子資料夾裡的檔案集中在一頁，可以依類型篩選。
- **從網站補資料。** 用名稱搜尋或貼上作品網址，看過預覽後勾選要匯入的欄位。自己填的欄位不會被蓋掉。

## 各類內容怎麼看

程式會依資料夾裡的檔案判斷類型，判斷錯了可以手動改。

### 漫畫與圖片

- 漫畫可以單頁、雙頁或條漫捲動，左翻右翻都行，也會記住讀到哪一頁。
- CBZ、CBR、CB7 不用解壓縮就能讀，讀完一本可以接著開下一本。
- 一般圖片有瀑布流、縮圖和列表三種排法，點開後可以縮放和拖曳。

### 小說

- 可以讀 TXT 和 EPUB，橫排直排都有，字級、行距和背景可以調。
- 有目錄、書籤和全文搜尋。中日韓文的舊編碼會自動判斷。

### 音樂

- 資料夾會顯示成專輯頁，曲名、演出者和曲序讀自檔案標籤。
- 播放佇列可以混放不同資料夾的音樂和影片，切去看別的資料夾也不會中斷。
- 長篇音檔可以改用 Podcast 方式顯示，記住每一集聽到哪裡。

### 影片

- 5 分鐘以上的影片會記住看到哪裡，下次接著播。
- 字幕支援 SRT、VTT、ASS 和 SSA，也能選 MKV、WebM 內嵌的文字字幕。時間、大小和顏色可以調，ASS／SSA 的特效不會顯示。

### 遊戲

- 能認出 Unity、Ren'Py、RPG Maker 等常見引擎。沒認出來的，可以自己把資料夾標成遊戲。
- 指定啟動檔後，就能從卡片或詳情頁開遊戲。直接啟動的會記錄遊玩時間，經 Locale Emulator 或 Steam 開的不會。
- 日文遊戲可以搭配 Locale Emulator，Flash 遊戲可以搭配你自己的播放器。這兩個程式要另外安裝。

## 適合誰

如果你的收藏早就在硬碟裡分好資料夾，不想為了一個軟體重新整理，M:orph 就是做給你用的。

它沒有手機同步、多人串流和影片轉檔，也不會幫你下載作品。

## 操作示範

畫面是英文介面，可以在設定裡換成繁體中文。

### 自己排卡片版面

開版面編輯器 → 拖進封面與欄位 → 用真實資料預覽並儲存。

![版面編輯器操作示範](../images/demo-editor.gif)

### 同一份收藏，換方式逛

卡片 → 表格 → 樹狀圖，點開直接預覽內容。

![切換卡片、表格與樹狀圖並預覽內容](../images/demo-views.gif)

## 畫面一覽

<table>
  <tr>
    <td width="33%" align="center"><img src="../images/01-main-card.png" alt="卡片模式"><br><sub><b>卡片模式</b></sub></td>
    <td width="33%" align="center"><img src="../images/02-table.png" alt="表格模式"><br><sub><b>表格模式</b></sub></td>
    <td width="33%" align="center"><img src="../images/03-tree.png" alt="樹狀圖模式"><br><sub><b>樹狀圖模式</b></sub></td>
  </tr>
</table>

<table>
  <tr>
    <td width="50%" align="center"><img src="../images/06-theme-glass.png" alt="霧白玻璃主題"><br><sub><b>霧白玻璃</b></sub></td>
    <td width="50%" align="center"><img src="../images/07-theme-paper.png" alt="暖紙墨橘主題"><br><sub><b>暖紙墨橘</b></sub></td>
  </tr>
</table>

## 開始使用

1. 到 [GitHub Releases](https://github.com/ZekeGan/Morph_media-browser/releases) 下載 Windows **安裝版**（不用管理員權限）或 **免安裝版**（解壓縮後開 `Morph.exe`）。程式還沒有簽章，第一次開啟若跳出 Windows SmartScreen，點「其他資訊 → 仍要執行」。
2. 點左下角「新增專案」，選你的收藏資料夾。
3. 開始逛。想改外觀就從工具列的「版面」開編輯器。

詳細步驟、備份與問題復原，見 [5 分鐘使用指南](USER_GUIDE.zh-TW.md)。

## 三個承諾

1. **不動原始檔案。** 不會搬移、改名或刪掉你原本的檔案與資料夾。不過新增專案後，掃描到的每個資料夾裡都會多一個 `.morph` 隱藏目錄，用來存封面、標籤這些資料。
2. **不碰遊戲內部。** 認出遊戲後，只在遊戲的主資料夾放一個 `.morph`，裡面的子資料夾不列出，也不寫入任何東西。沒認出來的遊戲會被當成一般資料夾，裡面也會建 `.morph`，要自己標成遊戲才會停。
3. **平常不連網。** 只有你自己按下搜尋、匯入、測試金鑰或檢查新版本時才會連線。

封面、標籤和評分會跟著資料夾走，換硬碟後可以接回來。遊玩時間、影片看到哪裡這類紀錄只留在原本那台電腦。

## 支援範圍

- **系統**：Windows x64，需要 WebView2（Windows 11 已內建）。沒有 macOS 和 Linux 版。
- **介面語言**：繁體中文、簡體中文、英文、日文、西班牙文。
- **圖片**：JPG、PNG、GIF、WebP、BMP、AVIF。不支援 HEIC、RAW 和 TIFF。
- **文件與壓縮檔**：TXT、EPUB、PDF、Markdown、ZIP／CBZ、RAR／CBR、7z／CB7。有加密的壓縮檔打不開。
- **影片**：MP4（H.264）和 WebM 最穩。HEVC、AC3／DTS 音訊和多數 MKV 不一定能播，可以改用外部播放器開啟。不能切換音軌。

可以匯入資料的網站如下，各站可能改版或限流。E-Hentai／ExHentai、Hitomi、Pixiv、Danbooru、itch.io、BOOTH、カクヨム和一般網頁只能貼網址，其他也能用名稱搜尋。

| 類型 | 網站 |
| --- | --- |
| 漫畫、動畫 | AniList、Bangumi、MangaDex、MangaUpdates、Kitsu、E-Hentai／ExHentai、Hitomi、nhentai |
| 遊戲、同人 | Steam、VNDB、DLsite、itch.io、BOOTH、SteamGridDB（要金鑰） |
| 書籍、小說 | Open Library、Google Books、小説家になろう、カクヨム |
| 音樂、影視 | MusicBrainz、Apple Music、Deezer、TMDB（要金鑰） |
| 圖片與其他 | Pixiv、Danbooru、Wikimedia Commons、Wikidata，以及一般 HTTPS 網頁的標題和封面 |

## 授權

[GNU GPL v3 或更新版本](../../LICENSE)，Copyright © 2024–2026 Zeke Gan。官方版本免費，只在 [GitHub Releases](https://github.com/ZekeGan/Morph_media-browser/releases) 發布。

- ✅ 可以免費使用、修改與分享。
- ✅ 修改後若對外散布，衍生版本須以相同授權公開原始碼。
- ❌ 「M:orph」名稱與標誌不在授權範圍內，見 [TRADEMARK.md](../../TRADEMARK.md) 與 [NOTICE.md](../../NOTICE.md)。

## 回報問題

一般問題或建議請開 [GitHub Issues](https://github.com/ZekeGan/Morph_media-browser/issues)，附上 M:orph 版本、Windows 版本、重現步驟與截圖。記得遮掉個人資料夾路徑，也不要上傳私密收藏或未授權檔案。安全漏洞請依 [SECURITY.md](../../.github/SECURITY.md) 私下回報。

## 專案狀態

目前為 **0.45.0-beta.1**（測試版），使用前建議先備份。內建備份只存設定和 `.morph` 裡的資料，不含你的媒體檔案。要做什麼、做得對不對由作者決定和驗收，程式是在 AI 協助下寫的。

[更新紀錄](../../CHANGELOG.md) · [使用指南](USER_GUIDE.zh-TW.md) · [開發文件](../README.md)
