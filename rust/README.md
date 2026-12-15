# Tauri 版外殼

只在 `tauri-spike` 分支。Rust 外殼（本資料夾）用系統的 WebView2 載入現有畫面；主程序程式（`src/backend/backend.ts`）跑在 Node 側車（[`src/backend/sidecar/`](../src/backend/sidecar/sidecar.ts)）；頁面經 `adapter.js` 取得原本 preload 提供的 `media`／`desktop`／`explorer`。資料流與安全邊界見 [ARCHITECTURE](../docs/architecture/ARCHITECTURE.md#資料流與邊界)。

## 建置

需要 Rust（MSVC）。產物是 `rust/target/release/morph.exe`，首次約 4 分鐘，之後約 2 分鐘。

```powershell
pnpm tauri:build
```

安裝檔與免安裝版用 `pnpm dist`（見 [IMPLEMENTATION](../docs/architecture/IMPLEMENTATION.md)）。電腦沒有 WebView2 時，安裝程式會下載安裝；免安裝版則顯示說明視窗。

## 測試用環境變數

- `MEDIA_VIEWER_TEST_DATA=<資料夾>`：資料改放這裡，不碰 `%APPDATA%\morph`。視窗全透明、不搶焦點、滑鼠可穿過、不進工作列、靜音，也不開原生對話框與外部程式。
- 再加 `MEDIA_VIEWER_TEST_INTERACTIVE=1` 或 `MEDIA_VIEWER_TEST_VISIBLE=1`：顯示一般視窗。
- `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<埠>`：讓 Playwright 經 CDP 連線。等 `/json` 列出 `tauri.localhost` 再連，太早反覆連線會讓 WebView2 當掉。

## 試點量測（R-626，2026-12-11，0.44.0-beta.1，6 張 1600×1200 JPG＋20 秒 720p 影片三支）

| | Electron | Tauri＋Node 側車 |
| --- | --- | --- |
| 安裝檔 | 121 MB | 30.5 MB（node.exe 未壓縮 86 MB、程式本體 4.7 MB） |
| 記憶體（私有，啟動後靜置） | 382 MB | 387 MB（WebView2 306＋Node 73＋殼 6） |
| 記憶體（私有，播完影片看完圖） | 566 MB | 633 MB（WebView2 466＋Node 94＋殼 6＋隱藏檔輔助 65） |
| H.264 MKV／H.264 MP4／HEVC MP4 | 都能播、能跳轉 | 都能播、能跳轉 |

## 開啟時間與記憶體（R-631，2026-12-15）

`pnpm measure`（先 `pnpm build`、`pnpm tauri:build`）：302 個資料夾、150 張 4000×3000 照片、3 支 1080p 影片，視窗隱形。單位 MB，「保留／實際佔用」；實際佔用是工作管理員預設顯示的那種算法。記憶體每版量一輪，各情境有數十 MB 的波動。

| 情境 | Electron | Tauri |
| --- | --- | --- |
| 開啟 10 秒後，首頁 | 458／173 | 453／170 |
| 開著資料夾卡片 | 440／226 | 490／224 |
| 看完 40 張照片，檢視器還開著 | 929／381 | 1026／430 |
| 播放 1080p 影片 | 1074／497 | 1057／509 |
| 回到卡片 60 秒後 | 897／408 | 877／390 |
| 縮小 60 秒後 | 864／392 | 870／384 |
| 空白 WebView2 視窗（兩次） | — | 183～219／65 |

Tauri 首頁的 453 是 WebView2 310、Node 77、PowerShell 58、外殼 6。開啟到首頁可用（三次）：Electron 7.8／6.6／5.4 秒，Tauri 16.5／7.9／6.3 秒；後端單獨就緒約 4.1 秒（第一次 7.8 秒）。

- 兩版的記憶體沒有實質差別；看過照片和影片後，回到卡片 60 秒仍比原本多約 170 MB（實際佔用），縮小也不會降。測試視窗關掉了瀏覽器的背景節流，縮小後的數字要在 R-633 用一般視窗再確認。
- 後端每次啟動都另開一個 PowerShell，把全部記錄資料夾重新設為隱藏（`hideDirectories`），300 個資料夾約 1.6 秒，早就設過也一樣；由 R-632 一併處理。

## 第二階段之後（R-632、R-633，2026-12-15，同一套量測）

單位 MB，「保留／實際佔用」。

| 情境 | Electron | Tauri | Tauri 改之前 |
| --- | --- | --- | --- |
| 開啟 10 秒後，首頁 | 442／176 | 402／137 | 453／170 |
| 開著資料夾卡片 | 434／222 | 427／189 | 490／224 |
| 看完 40 張照片，檢視器還開著 | 953／403 | 913／358 | 1026／430 |
| 播放 1080p 影片 | 1086／528 | 1005／472 | 1057／509 |
| 回到卡片 60 秒後 | 850／374 | 812／350 | 877／390 |
| 縮小 60 秒後 | 843／368 | 517／69 | 870／384 |

開啟到首頁可用（三次）：Electron 9.4／4.4／3.4 秒，Tauri 6.5／2.6／1.9 秒（改之前 16.5／7.9／6.3）；Tauri 的頁面約 0.6 秒開始載入（第一次 1.8 秒）。後端單獨就緒 1.4～2.2 秒（改之前約 4.1）。

- 設定隱藏的 1.6 秒幾乎都是 PowerShell 自己的啟動（空程式也要 1.2 秒），真正設定 300 個資料夾約 0.06 秒。
- 啟動時另外 2～4 秒花在逐筆清空上次的搜尋索引；改成整個丟掉重建。
- 接著 DevTools（含 Playwright 的 CDP）的頁面不會休眠，量縮小後的記憶體要先斷線；`pnpm measure` 已這樣做，隱形視窗也量得準。
