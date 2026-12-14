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

M:orph 是 Windows 本機資料夾瀏覽器。漫畫、小說、相簿、影音或遊戲都留在原本的資料夾就好，不用重新整理或改名，就能補上封面、標籤與評分，也能自己調整卡片排版。

## 功能

- **切換檢視方式**：同一份收藏能用卡片、表格或樹狀圖逛，每個專案各自記住篩選和排序。
- **自己排卡片版面**：封面、標題、標籤、評分都能拖進畫布調整，直接用你的資料夾即時預覽。
- **在程式裡直接看和開**：內建看圖、讀漫畫與小說、播音樂和字幕影片，也能設定遊戲啟動方式（含 Locale Emulator、Flash）。
- **需要時再上網抓資料**：查名稱或貼網址後先預覽，只挑要補的欄位匯入，不會整份蓋掉。
- **三種主題與五種語言**：內建深色經典、霧白玻璃、暖紙墨橘，以及繁中、簡中、英、日、西介面。

## 操作示範

示範與預覽畫面皆為英文介面，可在設定切換成繁體中文。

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

1. 到 [GitHub Releases](https://github.com/ZekeGan/Morph_media-browser/releases) 下載 Windows **安裝版**（`Morph-Setup-*.exe`，不用管理員權限）或 **免安裝版**（`Morph-Portable-*.exe`，點兩下就能開）。第一次開啟若跳出 Windows SmartScreen，點「其他資訊 → 仍要執行」。
2. 點左下角「新增專案」，選你的收藏資料夾。
3. 開始逛檔案，想改外觀就從工具列開版面編輯器。

詳細步驟、資料存放位置、備份與問題復原，見 [5 分鐘使用指南](USER_GUIDE.zh-TW.md)。

## 三個承諾

1. **不動原始檔案。** 不會主動搬移、改名或刪掉你原本的檔案與資料夾。
2. **不寫進遊戲資料夾。** 偵測到遊戲主目錄時會自動避開，不會在裡面建 `.morph` 或寫入任何檔案。
3. **資料跟著資料夾走，平常不連網。** 封面和標籤都存在各資料夾裡的 `.morph` 隱藏目錄，搬硬碟也能接回來。只有你主動上網查資料或抓圖時才會連線。

## 支援範圍

- 目前只提供 **Windows x64** 版本，還沒有 macOS 和 Linux 的打包檔。
- 內建支援常見圖片、CBZ／CBR／ZIP／7z 壓縮檔、TXT／EPUB、PDF、Markdown 與常見影音格式。遇上播不了的影片編碼，可以改用外部播放器開啟。
- 網站資料來源：Steam、DLsite、VNDB、Bangumi、AniList、E-Hentai／ExHentai、Hitomi、Pixiv、MusicBrainz、Open Library、Wikimedia Commons（受各站改版、鎖區或金鑰設定影響，部分來源有時會暫時抓不到）。

## 授權

[GNU GPL v3 或更新版本](../../LICENSE)，Copyright © 2024–2026 Zeke Gan。

- ✅ 可以免費使用、修改與分享。
- ✅ 修改後若對外散布，衍生版本須以相同授權公開原始碼。
- ❌ 「M:orph」名稱與標誌不在授權範圍內，見 [TRADEMARK.md](../../TRADEMARK.md) 與 [NOTICE.md](../../NOTICE.md)。

## 程式碼簽章政策

Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).（申請中：核准前發布的檔案尚未簽章。）

- **簽章範圍**：只簽本專案 [Releases](https://github.com/ZekeGan/Morph_media-browser/releases) 上的 Windows 安裝版與免安裝版。這些檔案由 GitHub Actions 從打了 tag 的原始碼建置（[發布流程](../../.github/workflows/release.yml)），在其他地方建置的檔案一律不簽。內附的 libarchive WebAssembly 由[另一個流程](../../.github/workflows/libarchive-wasm.yml)從固定版本、核對過雜湊的原始碼建置。
- **團隊角色**：
  - 提交與審查：[Zeke Gan](https://github.com/ZekeGan)
  - 核准（每次簽章都由人工核准）：[Zeke Gan](https://github.com/ZekeGan)
- **隱私政策**：This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it.（除非使用者或安裝、操作本程式的人明確要求，本程式不會將任何資訊傳送到其他網路系統。）M:orph 只在你搜尋或匯入網站資訊時才連線（例如以名稱搜尋，或從網址加入封面）；沒有遙測，也不會自動檢查更新。

## 回報問題

一般問題或建議請開 [GitHub Issues](https://github.com/ZekeGan/Morph_media-browser/issues)，附上 M:orph 版本、Windows 版本、重現步驟與截圖。記得遮掉個人資料夾路徑，也不要上傳私密收藏或未授權檔案。安全漏洞請依 [SECURITY.md](../../SECURITY.md) 私下回報。

## 專案狀態

目前版本是 **0.44.0-beta.1**（公開測試版，還沒到 1.0），使用前建議先留一份備份或用內建備份功能。產品方向、需求與驗收由作者主導，程式開發由 AI 協助完成。

[更新紀錄](../../CHANGELOG.md) · [使用指南](USER_GUIDE.zh-TW.md) · [貢獻方式](../../CONTRIBUTING.md) · [開發文件](../README.md)
