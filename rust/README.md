# Tauri 版外殼

只在 `tauri-spike` 分支。Rust 外殼（本資料夾）用系統的 WebView2 載入現有畫面；主程序程式（`src/backend/backend.ts`）跑在 Node 側車（[`src/backend/sidecar/`](../src/backend/sidecar/sidecar.ts)）；頁面經 `adapter.js` 取得原本 preload 提供的 `media`／`desktop`／`explorer`。資料流與安全邊界見 [ARCHITECTURE](../docs/architecture/ARCHITECTURE.md#資料流與邊界)。

## 建置

需要 Rust（MSVC）。產物是 `rust/target/release/morph.exe`，首次約 4 分鐘，之後約 2 分鐘。

```powershell
pnpm tauri:build
```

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
