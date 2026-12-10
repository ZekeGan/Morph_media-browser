<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/morph-mark-dark.svg">
    <img src="docs/brand/morph-mark-light.svg" alt="M:orph" width="96">
  </picture>
  <br>
  M:orph
</h1>

<p align="center"><strong>Media Browser</strong><br><em>同一份收藏，換個方式呈現。</em></p>

<p align="center">
  <a href="README.md">English</a> · 繁體中文 · <a href="README.ja.md">日本語</a>
</p>

**M:orph** 是一款 Windows 優先的**本機媒體收藏瀏覽器**。

如果你習慣把漫畫、小說、相簿、音樂、影片或遊戲直接收在電腦資料夾裡，M:orph 讓你**不搬移、不改名任何原始檔案**，就能替資料夾加上封面、標籤與評分，並自由設計瀏覽介面。

<p align="center">
  <img src="docs/images/01-main-card.png" width="840" alt="M:orph 暗色主題卡片模式主畫面">
</p>

---

## 核心特色

### 1. 三種模式切換，同一份收藏不同視角
自由切換 **卡片**（封面視覺瀏覽／瀑布流）、**表格**（欄位排序與大量比較）與 **樹狀圖**（階層目錄總覽），亦可切換為攤平的「檔案總覽」；每個專案各自記住篩選、排序與檢視設定。

<table>
  <tr>
    <td align="center"><img src="docs/images/02-table.png" alt="表格模式"><br>表格模式</td>
    <td align="center"><img src="docs/images/03-tree.png" alt="樹狀圖模式"><br>樹狀圖模式</td>
  </tr>
</table>

### 2. 版面你來決定：拖放卡片編輯器
從左側拖放封面、名稱、標籤、評分或啟動按鈕，套用預設範本，並用真實收藏資料即時預覽。支援**多來源欄位群組（Fallback）**——例如優先顯示 Steam 標題，缺漏時自動補上 DLsite 或手動名稱。

<p align="center">
  <img src="docs/images/04-editor.png" width="840" alt="M:orph 視覺化版面編輯器">
</p>

### 3. 瀏覽、閱讀、播放與遊戲啟動一次搞定
不用切來切去，點開就能看漫畫／Webtoon（含 CBZ／CBR／ZIP／7z 壓縮檔直讀）、讀橫／直排小說（TXT／EPUB）、聽音樂專輯（附底部全局播放列與跨專案佇列）、看外掛／內嵌字幕影片，或透過自訂啟動動作與 Locale Emulator／Flash 啟動遊戲。偵測到遊戲主資料夾時會自動列為保護區，絕不寫入遊戲內部。

### 4. 一鍵從網站補齊資料，資訊跟著資料夾走
輸入關鍵字搜尋或貼上網址，就能從 **Steam、DLsite、VNDB、Bangumi、AniList、E-Hentai／ExHentai、Hitomi、Pixiv、MusicBrainz、Open Library、Wikimedia Commons** 預覽並選擇性匯入欄位（僅在主動操作時連網）。所有資料都存在資料夾內的 `.morph` 隱藏目錄（相容舊版 `.media-viewer` 並自動升級），搬移硬碟或換電腦仍可完整接回；若遇失聯、重複 ID 或紀錄損壞，可從底部「**問題與復原**」檢視與復原。

### 5. 三種主題 × 五語系 × 窄視窗自適應
內建 **深色經典**、**霧白玻璃**、**暖紙墨橘** 三種主題，支援五種語言（繁中、簡中、英、日、西），選擇後立即套用；視窗變窄時工具列與詳情面板自動收合，不擠壓內容。

<table>
  <tr>
    <td align="center"><img src="docs/images/06-theme-glass.png" alt="霧白玻璃主題"><br>霧白玻璃</td>
    <td align="center"><img src="docs/images/07-theme-paper.png" alt="暖紙墨橘主題"><br>暖紙墨橘</td>
    <td align="center"><img src="docs/images/08-narrow.png" alt="窄視窗模式"><br>900px 窄視窗</td>
  </tr>
</table>

---

## 下載與快速上手

> **第一次使用？請看：[5 分鐘使用指南](docs/guides/USER_GUIDE.zh-TW.md)**

可在 [GitHub Releases](https://github.com/ZekeGan/Morph_media-browser/releases) 下載 Windows 版（目前為 **0.43 Beta**）：

| 版本 | 說明 |
| :--- | :--- |
| **安裝版** `Morph-Setup-*.exe` | 安裝至目前使用者，不需系統管理員權限。 |
| **免安裝版** `Morph-Portable-*.exe` | 雙擊即可直接執行，適合先試用。 |

目前測試版尚未進行程式碼簽章，Windows 首次執行若跳出 SmartScreen 警告，點「**其他資訊 → 仍要執行**」即可。

---

## 想 Fork 或參與開發（Build from Source）

環境需求：**Node.js 24+**、**pnpm 10+**（Windows 優先）。

```bash
git clone https://github.com/ZekeGan/Morph_media-browser.git
cd Morph_media-browser
pnpm install
pnpm dev
```

### 常用指令

| 指令 | 用途 |
| :--- | :--- |
| `pnpm dev` | 啟動 Electron＋Vite 開發模式（熱重載） |
| `pnpm build` | 型別檢查（`tsc --noEmit`）＋建置 `out/` |
| `pnpm test` | 以 Node 24 並行跑全部單元測試（`tests/*.test.ts`） |
| `pnpm test:ui:smoke` | 跑核心 6 支 Electron UI 冒煙測試（約 45 秒） |
| `pnpm test:ui:changed` | 只跑目前改動對應的 UI 測試 |
| `pnpm check:static` | 靜態檢查（UI 名稱、語系完整性、分層邊界、領域登錄、文件連結） |
| `pnpm dist` | 建置並打包 Windows 安裝版與可攜版到 `release/` |

### 目錄地圖

- `src/`：React 介面（`browse/`、`panel/`、`editor/`、`reader/`、`novel/`、`media/`、`game/`、`settings/`、`storage/`）
- `electron/`：主程序、檔案掃描、SQLite 索引與網站來源抓取（`sources/`）
- `shared/`：前後端共用的資料結構、驗證、格式升級與查詢語法
- `src/i18n/messages.json`：五種介面語系字典（建置時依語系懶載入分包）
- `docs/areas.json`：領域與測試對照表（新增或搬移原始檔、測試檔時需同步更新）

技術棧：Electron、React 19、Vite 8、TypeScript、Mantine 8、Node SQLite、Playwright。進一步的貢獻規則與系統架構見 [CONTRIBUTING.md](CONTRIBUTING.md)、[CLAUDE.md](CLAUDE.md) 與 [架構文件](docs/architecture/ARCHITECTURE.md)。

---

## 程式碼簽章政策

Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).（申請中：核准前發布的檔案尚未簽章。）

- **簽章範圍**：只簽本專案 [Releases](https://github.com/ZekeGan/Morph_media-browser/releases) 上的 Windows 安裝版與免安裝版。這些檔案由 GitHub Actions 從打了 tag 的原始碼建置（[發布流程](.github/workflows/release.yml)），在其他地方建置的檔案一律不簽。內附的 libarchive WebAssembly 由[另一個流程](.github/workflows/libarchive-wasm.yml)從固定版本、核對過雜湊的原始碼建置。
- **團隊角色**：
  - 提交與審查：[Zeke Gan](https://github.com/ZekeGan)
  - 核准（每次簽章都由人工核准）：[Zeke Gan](https://github.com/ZekeGan)
- **隱私政策**：This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it.（除非使用者或安裝、操作本程式的人明確要求，本程式不會將任何資訊傳送到其他網路系統。）M:orph 只在你搜尋或匯入網站資訊時才連線（例如以名稱搜尋，或從網址加入封面）；沒有遙測，也不會自動檢查更新。

---

## 開發狀態與授權

- **狀態**：**0.43 Beta**（變動記錄見 [CHANGELOG.md](CHANGELOG.md) 與 [WORK_ITEMS.md](docs/WORK_ITEMS.md)）· **Human-led, AI-built**
- **文件**：[使用指南](docs/guides/USER_GUIDE.zh-TW.md) · [文件索引](docs/README.md) · [安全政策](SECURITY.md)
- **授權**：Copyright (C) 2024–2026 **Zeke Gan**（[GitHub](https://github.com/ZekeGan)）。採用 **GNU GPL v3 或更新版本**授權：可自由使用、修改與分享。「M:orph」名稱與標誌不在授權範圍內，見 [TRADEMARK.md](TRADEMARK.md) 與 [NOTICE.md](NOTICE.md)。
