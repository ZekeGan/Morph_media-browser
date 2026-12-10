# R-626 Tauri 試點

只在 `tauri-spike` 分支。Tauri 殼（`tauri/`）載入現有畫面，主程序程式原封不動跑在 Node 側車（`sidecar/`），頁面經 `tauri/adapter.js` 取得原本 preload 提供的 `media`／`desktop`／`explorer`。

## 建置與量測

```powershell
pnpm build
node spike/prepare.mjs
cd spike/tauri; ..\..\node_modules\.bin\tauri build; cd ../..
pnpm exec tsx spike/measure.ts "<Electron 版 Morph.exe>" spike/tauri/target/release/morph-spike.exe <測試媒體資料夾> <暫存資料夾>
```

量測兩邊各用自己的暫存資料夾（Electron 用 `MEDIA_VIEWER_TEST_DATA`，Tauri 用 `MORPH_SPIKE_DATA`），不碰 `%APPDATA%\morph`。`MORPH_SPIKE_CHOOSE` 讓資料夾對話框自動回答，只給量測用。

## 結果（2026-12-11，0.44.0-beta.1，6 張 1600×1200 JPG＋20 秒 720p 影片三支）

| | Electron | Tauri＋Node 側車 |
| --- | --- | --- |
| 安裝檔 | 121 MB | 30.5 MB（node.exe 未壓縮 86 MB、程式本體 4.7 MB） |
| 記憶體（私有，啟動後靜置） | 382 MB | 387 MB（WebView2 306＋Node 73＋殼 6） |
| 記憶體（私有，播完影片看完圖） | 566 MB | 633 MB（WebView2 466＋Node 94＋殼 6＋隱藏檔輔助 65） |
| H.264 MKV／H.264 MP4／HEVC MP4 | 都能播、能跳轉 | 都能播、能跳轉 |
| Playwright 驅動 | 原生 | 經 CDP 連 WebView2 可用 |

試點沒做：影片縮圖（nativeImage）、金鑰加密（safeStorage）、啟動外部程式、拖入字幕、關閉時等候進行中的操作。
