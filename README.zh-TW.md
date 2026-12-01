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

**M:orph** 是一款 Windows 優先的**本機優先（Local-first）媒體收藏瀏覽器**。

如果你習慣把漫畫、小說、相簿、音樂、影片或遊戲直接收在電腦資料夾裡，M:orph 讓你**不用搬移或改名任何原始檔案**，就能替每個資料夾加上封面、標籤、評分與網站資料，並用自己設計的卡片、表格或樹狀圖介面來瀏覽、閱讀、播放與啟動。

---

## 30 秒看懂 M:orph

| 能力 | 說明 |
| :--- | :--- |
| **不動原檔、資料跟著資料夾走** | 只在受管資料夾寫入隱藏的 `.media-viewer` 可攜記錄，資料夾搬移到別顆硬碟或電腦都能直接接回。 |
| **三種瀏覽模式** | **卡片**（視覺瀏覽／瀑布流）、**表格**（欄位排序／比較）、**樹狀圖**（階層總覽）；各專案獨立記住設定。 |
| **視覺化卡片版面編輯器** | 拖放封面、名稱、標籤、評分、進度與按鈕，支援預設範本、真實資料預覽與**多來源欄位群組（Fallback）**。 |
| **整合閱讀、播放與遊戲啟動** | 內建漫畫／Webtoon 閱讀器、直排小說閱讀器、音樂專輯與全局播放列、影片播放器（支援字幕與外部播放器），以及遊戲動作／Locale Emulator／Flash 啟動。 |
| **智慧網站資料匯入** | 支援 Steam、DLsite、VNDB、Bangumi、AniList、E-Hentai／ExHentai、Hitomi、Pixiv、MusicBrainz、Open Library、Wikimedia Commons（僅在主動預覽時連網）。 |
| **三主題 × 五語系** | 提供深色經典、霧白玻璃、暖紙墨橘三種主題，支援繁體中文、簡體中文、英文、日文與西班牙文。 |

<table>
  <tr>
    <td align="center"><img src="docs/images/01-main-card.png" alt="卡片模式"><br>卡片模式（深色）</td>
    <td align="center"><img src="docs/images/02-table.png" alt="表格模式"><br>表格模式</td>
    <td align="center"><img src="docs/images/03-tree.png" alt="樹狀模式"><br>樹狀模式</td>
  </tr>
</table>

<p align="center">
  <img src="docs/images/04-editor.png" width="800" alt="版面編輯器：左邊是組件，中間是畫布與真實資料預覽，右邊是組件設定">
</p>

<table>
  <tr>
    <td align="center"><img src="docs/images/06-theme-glass.png" alt="霧白玻璃主題"><br>霧白玻璃</td>
    <td align="center"><img src="docs/images/07-theme-paper.png" alt="暖紙墨橘主題"><br>暖紙墨橘</td>
    <td align="center"><img src="docs/images/08-narrow.png" alt="窄視窗響應式版面"><br>窄視窗瀏覽</td>
  </tr>
</table>

---

## 下載與使用

> **詳細步驟與功能說明請看：[繁體中文使用指南](docs/guides/USER_GUIDE.zh-TW.md)**

可在 [GitHub Releases](https://github.com/ZekeGan/Morph_media-browser/releases) 下載 Windows 版（目前為 **0.42 Beta** 測試階段）：

| 版本 | 說明 |
| :--- | :--- |
| **安裝版** `Morph-Setup-*.exe` | 安裝至目前使用者，不需系統管理員權限。 |
| **免安裝版** `Morph-Portable-*.exe` | 雙擊即可直接執行，適合試用。 |

目前測試版尚未進行程式碼簽章，Windows 首次執行時若出現 SmartScreen 警告，請點「**其他資訊 → 仍要執行**」。

---

## 資料保存設計

```mermaid
flowchart LR
  F["媒體資料夾"] --> FR["可攜資料夾記錄<br/>.media-viewer"]
  PR["專案根目錄"] --> PS["可攜專案設定"]
  FR --> L["專案版面"]
  PS --> L
  L --> C["畫面上的組件"]
  FR --> IDX[("SQLite 搜尋索引<br/>%APPDATA%\\media-viewer")]
  PS --> IDX
  classDef source fill:#FAEEDA,stroke:#854F0B,color:#633806
  class FR,PS source
```

- **橘色部分是唯一資料來源**：跟著資料夾與專案走；本機 SQLite 索引與設定放在 `%APPDATA%\media-viewer`，隨時可重建。
- **遊戲保護區**：偵測到遊戲根目錄時不主動在遊戲內部寫入記錄，避免影響遊戲運作。

---

## 想 Fork 或參與開發（Build from Source）

環境需求：**Node.js 24+**、**pnpm 10+**（Windows 優先；macOS 僅供唯讀／資料測試參考）。

```bash
git clone https://github.com/ZekeGan/Morph_media-browser.git
cd Morph_media-browser
pnpm install
pnpm dev
```

### 常用開發與打包指令

| 指令 | 用途 |
| :--- | :--- |
| `pnpm dev` | 啟動 Electron＋Vite 開發模式（熱重載） |
| `pnpm build` | 型別檢查（`tsc --noEmit`）並建置 `out/` |
| `pnpm test` | 以 Node 24 並行跑全部單元測試（`tests/*.test.ts`） |
| `pnpm test:ui:smoke` | 跑核心 6 支 Electron UI 冒煙測試（約 45 秒） |
| `pnpm test:ui:changed` | 只跑與目前改動相關的 UI 測試 |
| `pnpm test:ui:all` | 平行跑全部 Electron UI 測試（建議發版前執行） |
| `pnpm check:static` | 靜態檢查（UI 名稱、語系完整性、分層邊界、領域登錄、文件連結） |
| `pnpm dist` | 建置並打包 Windows 安裝版與可攜版到 `release/` |

### 想客製／Fork 時的核心入口

- `src/`：React 介面（`browse/`、`panel/`、`editor/`、`reader/`、`novel/`、`media/`、`game/`）
- `electron/`：主程序、檔案掃描、SQLite 索引與網站來源抓取（`sources/`）
- `shared/`：前後端共用的資料結構、驗證、格式升級與查詢語法
- `src/i18n/messages.json`：五種介面語系字典（修改文字後可用 `pnpm i18n diff` 檢查）
- `docs/areas.json`：領域與測試對照表（新增或搬移原始檔、測試檔時需同步更新）

技術棧：Electron、React 19、Vite 8、TypeScript、Mantine 8、Node SQLite、Playwright。進一步的架構與規範請看 [CONTRIBUTING.md](CONTRIBUTING.md)、[CLAUDE.md](CLAUDE.md)、[架構文件](docs/architecture/ARCHITECTURE.md) 與 [執行與驗證](docs/architecture/IMPLEMENTATION.md)。

---

## 開發狀態與授權

- **狀態**：**0.42 Beta**（持續開發中，變動記錄見 [CHANGELOG.md](CHANGELOG.md) 與 [WORK_ITEMS.md](docs/WORK_ITEMS.md)）。
- **開發方式**：**Human-led, AI-built** — 方向、需求與驗收由作者主導，程式碼在作者指示與審查下透過 AI 代理完成。
- **文件索引**：[docs/README.md](docs/README.md) · [產品範圍](docs/PRODUCT.md) · [安全政策](SECURITY.md)
- **授權**：Copyright (C) 2024–2026 **Zeke Gan**（[GitHub](https://github.com/ZekeGan)）。採用自訂原始碼公開授權：可免費使用、修改與分享；原樣或僅有表面修改的版本轉售須經作者書面許可，完整條款見 [LICENSE](LICENSE)。
