# Tauri 版外殼

Rust 外殼（本資料夾）用系統的 WebView2 載入畫面（`dist/`，由 `pnpm build` 產生），所有後端邏輯直接跑在同一個程序的 `src-tauri/core`（R-660～R-664 已完全移除 Node 側車與 `node.exe`）；頁面經 `adapter.js` 取得 `media`／`desktop`／`explorer`。資料流與安全邊界見 [ARCHITECTURE](../docs/architecture/ARCHITECTURE.md#資料流與邊界)。

## 建置

需要 Rust（MSVC）。產物是 `src-tauri/target/release-fast/morph.exe`，從頭編譯約 4～10 分鐘，小修改之後約 1～3 分鐘（發布用的 `pnpm tauri:build:release` 輸出在 `target/release/`）。記憶體少的電腦先設環境變數 `CARGO_BUILD_JOBS=3`，讓 cargo 少開幾個工作。

```powershell
pnpm tauri:build
```

安裝檔與免安裝版用 `pnpm dist`（見 [IMPLEMENTATION](../docs/architecture/IMPLEMENTATION.md)）。電腦沒有 WebView2 時，安裝程式會下載安裝；免安裝版則顯示說明視窗。

## 測試用環境變數

- `MEDIA_VIEWER_TEST_DATA=<資料夾>`：資料改放這裡，不碰 `%APPDATA%\morph`。視窗全透明、不搶焦點、滑鼠可穿過、不進工作列、靜音，也不開原生對話框與外部程式。
- 再加 `MEDIA_VIEWER_TEST_INTERACTIVE=1` 或 `MEDIA_VIEWER_TEST_VISIBLE=1`：顯示一般視窗。
- `MEDIA_VIEWER_TEST_DEBUG_PORT=<埠>`（要同時設 `MEDIA_VIEWER_TEST_DATA`）：讓 Playwright 經 CDP 連線。等 `/json` 列出 `tauri.localhost` 再連，太早反覆連線會讓 WebView2 當掉。

以下三段是換掉 Electron 時的量測紀錄，只供比較；當時的 Node 側車已在 R-664 移除。

## 試點量測（R-626，2026-12-11，0.44.0-beta.1，6 張 1600×1200 JPG＋20 秒 720p 影片三支）

| | Electron | Tauri＋Node 側車 |
| --- | --- | --- |
| 安裝檔 | 121 MB | 30.5 MB（node.exe 未壓縮 86 MB、程式本體 4.7 MB） |
| 記憶體（私有，啟動後靜置） | 382 MB | 387 MB（WebView2 306＋Node 73＋殼 6） |
| 記憶體（私有，播完影片看完圖） | 566 MB | 633 MB（WebView2 466＋Node 94＋殼 6＋隱藏檔輔助 65） |
| H.264 MKV／H.264 MP4／HEVC MP4 | 都能播、能跳轉 | 都能播、能跳轉 |

## 開啟時間與記憶體

`pnpm measure`（先 `pnpm tauri:build`）：302 個資料夾、150 張 4000×3000 照片、3 支 1080p 影片，視窗隱形。下表是 0.44.0-beta.1（2026-12-22）的實際佔用，也就是工作管理員預設顯示的那種算法；各情境有數十 MB 的波動。

| 情境 | 實際佔用（MB） |
| --- | --- |
| 開啟 10 秒後，首頁 | 105 |
| 開著資料夾卡片 | 136 |
| 看完 40 張照片，檢視器還開著 | 242 |
| 播放 1080p 影片 | 259 |
| 回到卡片 60 秒後 | 42 |
| 縮小 60 秒後 | 55 |

- 開啟到首頁可用 1.1～1.2 秒，剛開機的第一次約 2.2 秒。
- 第一次建立專案（每個資料夾寫一筆記錄，R-689）：每個資料夾在 SSD 約 5 毫秒、硬碟約 26 毫秒；800 個資料夾之後的掃描約 0.3～0.4 秒。
- 接著 DevTools（含 Playwright 的 CDP）的頁面不會休眠，量縮小後的記憶體要先斷線；`pnpm measure` 已這樣做，隱形視窗也量得準。
- 較舊版本的數字（Electron、含 Node 側車）在這個檔案的 git 歷史。
