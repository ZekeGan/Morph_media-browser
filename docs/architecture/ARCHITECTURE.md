# 現況架構與定位

> 最後確認：2026-12-18（R-645）。模組責任、資料流與安全邊界；改動模組責任或資料流時同批更新本頁的圖。

依目前程式整理；版本與依賴查 package.json。此頁只持有模組責任，功能規格由 [任務索引](../README.md) 導向。舊 Next.js／View／Cell／DataType／JsonStorage 原型不是目標資料模型。

## 名稱與識別字

產品名稱是 **M:orph**（副標題 Media Browser）；套件名稱 `morph`、安裝檔名 `Morph`。資料夾內的隱藏目錄為 `.morph`、使用者資料資料夾為 `%APPDATA%\morph`（R-587：啟動時自動將 `%APPDATA%\media-viewer` 遷移至 `%APPDATA%\morph`；資料夾記錄讀取雙相容 `.morph`／`.media-viewer`，於受控寫入時原子改名遷移）。為了相容既有資料格式，下列內部識別字**沿用舊名稱，不隨產品改名**：記錄與設定的 `kind`（`media-viewer.folder`、`media-viewer.project`、`media-viewer.settings`、`media-viewer.project-export`、`media-viewer.settings-backup`）、拖放資料類型 `application/x-media-viewer-*`。這些是資料格式的一部分，更動需要遷移（見 [儲存安全](STORAGE_OPTIONS.md)）。

## 資料流與邊界

資料從資料夾變成畫面的路徑：兩份可攜記錄是資料來源，搜尋索引是可重建的副本。

```mermaid
flowchart LR
  F["Folders"] --> FR["Folder records<br/>.morph"]
  PR["Project root"] --> PS["Project settings"]
  FR --> L["Project layout"]
  PS --> L
  L --> C["Components on screen"]
  FR --> IDX[("SQLite index<br/>rebuildable")]
  PS --> IDX
  classDef source fill:#FAEEDA,stroke:#854F0B,color:#633806
  class FR,PS source
```

資料夾（C-154）：所有 TypeScript 在 `src/`——`src/ui/` 畫面、`src/backend/` 後端（跑在 Node 側車）、`src/shared/` 共用型別與純邏輯；`rust/` 是 Tauri 外殼。畫面建置到 `rust/dist`，安裝檔在 `.output/`。

行程邊界與模組：只有後端（以下也稱 main）碰檔案系統，每個模組的責任見下方「按問題找入口」。`src/shared/`（型別與純邏輯）由 renderer 與 main 共同引用。三層之間的引用方向由 `scripts/check-layers.mjs` 在提交前檢查（renderer 與 shared 不引用 main，shared 也不引用 renderer、Node、React）。renderer 的 `src/ui/` 依功能分資料夾，名稱對應 [領域登錄表](../areas.json)（`browse/`、`panel/`、`editor/`、`media/`、`video/` 等；共用元件在 `common/`，全域樣式在 `styles/`，主題與語系在 `themes/`、`i18n/`）；功能專屬的 css 與元件放在同一資料夾，`App.tsx`、`main.tsx` 留在 `src/ui/` 根目錄。

```mermaid
flowchart TB
  R["renderer · src/ui/<br/>App · DesktopShell · BrowseWorkspace<br/>Editor · FolderPanel · Viewers"]
  P["adapter.js<br/>window.media · explorer · desktop"]
  M["main · src/backend/<br/>Library · Explorer · game-detection · game-extras<br/>SearchIndex · WorkspaceStore · metadata"]
  subgraph S["Storage and outside"]
    direction LR
    Rec[("Portable records<br/>source of truth")]
    Orig[("Original files<br/>read only")]
    SQ[("Search index<br/>rebuildable")]
    Set[("Local settings<br/>%APPDATA%")]
    Net(["External sites"])
    Games(["Games and Steam<br/>started by the user"])
  end
  R <-->|"requests / results"| P
  P <-->|"HTTP 127.0.0.1"| M
  M --> Rec
  M --> Orig
  M --> SQ
  M --> Set
  M --> Net
  M -->|"launch, Steam URL"| Games
  Games -.->|"process ends: play time"| Set
  classDef source fill:#FAEEDA,stroke:#854F0B,color:#633806
  class Rec source
```
`src/ui/main.tsx → PlaybackProvider → App → DesktopShell / BrowseWorkspace → window.media / explorer / desktop → adapter.js → main → Library / Explorer / WorkspaceStore`

Renderer 負責畫面、草稿與互動；`rust/adapter.js` 只暴露受控 API；main 驗證請求與呼叫來源、執行檔案及系統操作。頁面在 WebView2 的程序沙箱裡，沒有 Node；Tauri 只給它操作自己視窗的權限（`rust/capabilities/default.json`）。不能讓 renderer 任意讀路徑、執行命令或繞過 main 的身分／邊界檢查。唯一由畫面帶入的檔案是拖入字幕：路徑由 WebView2 交給 Rust 外殼再給側車，renderer 只能交出 File，看不到也無法指定路徑字串。

後端由 `src/backend/backend.ts` 的 `startBackend` 啟動，跑在 Node 側車裡；外殼經 `NativeHost` 提供只有它能做的事（對話框、剪貼簿、開啟檔案、圖片與影片縮圖、視窗事件）。從 Node 換到 Rust 的工作（C-155）放在 `rust/core`，不依賴 Tauri，用 `pnpm test:rust` 單獨測試；側車檢查路徑後以 [core](../../src/backend/core.ts) 的 `coreOperation` 只傳路徑與參數，取回 JSON 或原始位元組，長工作邊讀邊回報；寫檔只在兩個地方：收藏的記錄由 `rust/core/src/library` 讀寫（R-645），程式自己的檔案（設定、金鑰、備份）由 `files`、`settings`、`keys`、`backup`（R-644）。收藏的狀態由 Rust 持有，側車的 `Library` 只轉問並留一份副本給 `explorer*.ts` 讀；每次回答只帶和上一版的差別。跨多筆記錄的修改先存副本與「未完成」清單，中途停止時下次啟動自動復原（規則見 [STORAGE_OPTIONS](STORAGE_OPTIONS.md#中途停止時的復原)）。單元測試沒有視窗，改由 `rust/core/src/main.rs` 的小程式回答同樣的訊息：

```mermaid
flowchart LR
  R["renderer · src/ui/<br/>(WebView2)"]
  A["adapter.js<br/>window.media · explorer · desktop"]
  S["Node sidecar · src/backend/sidecar<br/>startBackend"]
  H["Rust shell · rust<br/>window · dialogs"]
  C["rust/core<br/>picture thumbnails · thumbnail cache · file ranges · audio tags & covers<br/>ZIP · MKV subtitles · novels · folder contents<br/>collection records · scan · clean-up · export<br/>game detection · hidden attribute<br/>search index · album facts (SQLite)<br/>website sources (HTTPS)<br/>settings · website keys (DPAPI) · backup folders"]
  X["second morph.exe<br/>libarchive: RAR · 7z"]
  R <--> A
  A <-->|"HTTP 127.0.0.1<br/>IPC token + Origin"| S
  A -->|"media address<br/>media token"| S
  A <-->|"own window, sidecar ports"| H
  S <-->|"stdin / stdout"| H
  H --> C
  C --> Rec[("Portable records<br/>source of truth")]
  C <-->|"pipes"| X
```

側車只聽 127.0.0.1，每個請求都檢查 Host；IPC 與事件需要每次啟動產生的 token 加上 Tauri 頁面的 Origin，媒體網址用另一個 token，嵌入檢視的檔案讀得到自己的網址也不能呼叫 IPC。對話框、開檔、加密與隱藏屬性只由側車經 stdin/stdout 向 Rust 提出，頁面沒有這些權限；設定隱藏只接受 `.morph`／`.media-viewer` 資料夾。遊戲辨識與每個資料夾的內容統計全部唯讀；掃描、邊界判斷、隱藏屬性與記錄寫入都在 `rust/core/src/library`，每次寫入前重驗路徑沒有離開專案、沒有經過連結。兩個可重建的本機索引（`search.sqlite`、`media-facts.sqlite`）的路徑由側車指定且必須是 `.sqlite`。

視窗先開，側車同時啟動：兩個 token 在啟動腳本裡（只給最上層頁面），連接埠等側車開始接聽後由頁面用 `sidecar_ports` 取得，在那之前所有呼叫都等待、內嵌頁框一律不能連網，畫面是 `StartScreen`。縮小約 30 秒後 WebView2 休眠（`rust/src/sleep.rs`），播放中不休眠；側車照常運作。資料在 `%APPDATA%\morph`，與舊的 Electron 版（0.44 以前）共用，以同一個 `lockfile` 互斥，不能同時開。

滑鼠側鍵由 `adapter.js` 從頁面的 mouseup 經 `desktop.onFolderNavigation` 傳入工作區，並取消側鍵的 DOM 預設動作。BrowseWorkspace 再檢查命中區域、可見浮層與忙碌狀態，最後仍經 `visit` 驗證目的地；此通知不授予讀寫路徑權限。訂閱隨工作區卸載清除。

## 按問題找入口

| 範圍 | 主要檔案／符號 | 責任 |
| --- | --- | --- |
| 啟動／IPC／協定／系統操作 | [backend](../../src/backend/backend.ts)、[sidecar](../../src/backend/sidecar/sidecar.ts)、[app_data](../../rust/core/src/app_data.rs)；外殼與 `adapter.js` 在 [rust/](../../rust/README.md) | 視窗、userData 啟動遷移、來源驗證、原生對話框、受控媒體串流 |
| IPC 請求檢查與 library 分派 | [ipc-requests](../../src/backend/ipc-requests.ts)、[library-dispatch](../../src/backend/library-dispatch.ts) | 每個 IPC 入口先驗證呼叫來源，再檢查請求形狀（動作在允許清單、各欄位型別）；巢狀內容由寫入端驗證。library 請求在 library-dispatch 轉成 Library、備份與原生對話框呼叫，資料夾選擇以短期代號交給 renderer |
| 專案與可攜記錄 | [library](../../rust/core/src/library/mod.rs)（側車入口 [library](../../src/backend/library.ts) `Library`） | 已連結的專案、資料夾記錄與狀態；一次只做一個修改，讀取與取消不必等它。同層模組：[狀態](../../rust/core/src/library/state.rs)、[掃描](../../rust/core/src/library/scan.rs)、[專案設定](../../rust/core/src/library/project.rs)、[單一資料夾](../../rust/core/src/library/row.rs)、[畫面要求的記錄修改](../../rust/core/src/library/edits.rs)（R-646：閱讀位置、資料夾類型、遊戲按鈕、圖片組件與欄位值，含多個資料夾一起改）、[遊戲按鈕的目標與外部程式](../../rust/core/src/library/targets.rs)（R-646：綁定與檢查目標、按鈕要開什麼或啟動什麼、遊戲頁的 Steam／商店／存檔按鈕）、[外來資料](../../rust/core/src/library/imports.rs)（R-646：網站的值與圖片、網址圖片、匯入字幕與刪除圖片；預覽留在 Rust 等匯入）、[清理與復原](../../rust/core/src/library/cleanup.rs)、[移除](../../rust/core/src/library/removal.rs)、[欄位維護](../../rust/core/src/library/fields.rs)、[匯出匯入](../../rust/core/src/library/export.rs)；移除與欄位維護共用 [maintenance](../../rust/core/src/library/maintenance.rs) 的副本、回滾與中斷復原 |
| 讀寫單一記錄／路徑 | [record_files](../../rust/core/src/library/record_files.rs)、[folder](../../rust/core/src/folder.rs)（側車入口 [files](../../src/backend/files.ts)） | 資料目錄的位置與改名、讀取即升級、檢查版本後原子替換並留 `.bak`、路徑範圍與連結檢查、隱藏目錄 |
| 媒體／縮圖／字幕／遊戲動作 | [explorer](../../src/backend/explorer.ts) `Explorer` | request 協調（R-646：修改記錄的請求交給 Rust 的 [edits](../../rust/core/src/library/edits.rs)，遊戲按鈕與外部程式交給 [targets](../../rust/core/src/library/targets.rs)，外來資料交給 [imports](../../rust/core/src/library/imports.rs)；側車只開對話框並照 Rust 的回答開檔或啟動程式）；其餘函式在同層模組並由 `Explorer` 轉呼叫：[請求分派](../../src/backend/explorer-dispatch.ts)、[內容列表](../../src/backend/explorer-content.ts)（R-646：列出、排序、分批與檔案總覽由 Rust 的 [content](../../rust/core/src/content.rs) 做，側車只給位址）、[串流與縮圖](../../src/backend/explorer-stream.ts)（R-646：Range 與位元組由 Rust 的 [stream](../../rust/core/src/stream.rs)、縮圖快取由 [thumb_cache](../../rust/core/src/thumb_cache.rs)、音樂標籤與封面由 [audio](../../rust/core/src/audio.rs) 做；排隊仍在側車）、[閒置時預產縮圖](../../src/backend/thumbnail-warm.ts)（R-505，畫面閒置時由 `warmThumbnails` 請求開始、任何輸入即停）、[圖片縮圖解碼](../../rust/core/src/thumbnail.rs)（R-639，Rust；由 `NativeHost.pictureThumbnail` 交給外殼）、[外部資料與圖片網址的預覽](../../src/backend/explorer-source.ts)、[檔案總覽](../../src/backend/explorer-overview.ts)、[媒體檔案分類](../../src/backend/media-files.ts)；另有 content/overview/stream/thumbnail、目標綁定與執行、外部資料套用 |
| 遊戲辨識 | [game](../../rust/core/src/game.rs)、[scan](../../rust/core/src/scan.rs)（側車入口 [game-detection](../../src/backend/game-detection.ts)） | 有限探測、證據與 ROOT 邊界 |
| 遊戲附加功能 | [game_extras](../../rust/core/src/game_extras.rs)、[renpy](../../rust/core/src/renpy.rs)、[targets](../../rust/core/src/library/targets.rs)（R-646：按鈕與遊戲頁的判斷都在 Rust） | Steam App ID、商店網址、依引擎推算存檔資料夾、附帶程式與說明書建議（R-305～R-310），全部唯讀；由 `Explorer` 的 gameExtras／gameAvailability（R-409，卡片上多個遊戲的附加按鈕可用性，一次最多 60 筆、不偵測引擎）／runExtra 等請求呼叫。直接啟動的 EXE 結束時，main 把遊玩時間寫進 `WorkspaceStore`（本機設定，不進可攜記錄） |
| 搜尋索引 | [search](../../rust/core/src/search.rs)、[query](../../rust/core/src/query.rs)（側車入口 [search-index](../../src/backend/search-index.ts) `SearchIndex`） | SQLite、Unicode 子字串 grams、查詢語法、分頁；可重建，非資料來源。每個資料夾有哪些可搜尋的值由 [library/index](../../rust/core/src/library/index.rs) 從收藏的狀態決定，只寫有變的資料夾 |
| 卡片的專輯與影片資料 | [facts](../../rust/core/src/facts.rs)、[audio](../../rust/core/src/audio.rs)（側車入口 [media-facts](../../src/backend/media-facts.ts)） | 音訊與影片數、標籤、總長度；可重建的 SQLite |
| 本機 UI 設定 | [settings](../../rust/core/src/settings/mod.rs)（側車入口 [workspace](../../src/backend/workspace.ts) `WorkspaceStore`） | 群組／排序／窗格／偏好；`valid` 驗證、`package` 管設定包的允許清單與合併、`format` 管版本；寫檔在 [files](../../rust/core/src/files.rs)（先寫暫存檔再換名，前一份留成 `.bak`） |
| 備份 | [backup](../../rust/core/src/backup.rs)（側車入口 [backup](../../src/backend/backup.ts)） | 建立、列出、複製、刪除備份資料夾與讀 `backup.json`；各專案的匯出與匯入由 [library/export](../../rust/core/src/library/export.rs) 做，順序與設定包的還原由側車安排 |
| 網站金鑰 | [keys](../../rust/core/src/keys.rs)（側車入口 [keys](../../src/backend/keys.ts)） | 以 Windows 帳號的 DPAPI 與 AES-GCM 加密，格式與 Electron 版相同；只有向該網站送請求時才交給側車 |
| 外部來源 | [sources](../../rust/core/src/sources/mod.rs)（側車入口 [sources](../../src/backend/sources.ts)） | [分類註冊](../../src/shared/sources.ts)決定網址屬於哪個網站；側車取金鑰並把錯誤代碼換成句子，其餘在 Rust：[net](../../rust/core/src/sources/net.rs) 是唯一的對外連線（時間、大小、重試、私有位址檢查 R-334），[site](../../rust/core/src/sources/site.rs) 限制每站的固定主機，其餘檔案是各網站、名稱搜尋與網頁讀取。測試用 [network](../../tests/support/network.ts) 代替網路 |
| 契約與驗證 | [model](../../src/shared/model.ts)（R-369：只重新匯出 [modelTypes](../../src/shared/modelTypes.ts) 型別與上限、[modelValidation](../../src/shared/modelValidation.ts) 驗證、[modelCells](../../src/shared/modelCells.ts) 組件輔助）、[explorer](../../src/shared/explorer.ts)、[workspace](../../src/shared/workspace.ts) | 型別及寫入前的 runtime 驗證（validateProject、validateDetails 等）；IPC 入口的形狀檢查在 ipc-requests。修改 IPC 時型別、ipc-requests 與呼叫端一起改 |
| 操作通知契約 | [notifications](../../src/shared/notifications.ts)、[Toasts](../../src/ui/notices/Toasts.tsx) | main／Explorer 以完成數與問題數建立通知等級；App 接收 notice，例外明確標為 error；Toasts 負責標題、角色及收起時機。專案匯出、清理等操作的顯示文字由 main 組合；均屬瞬時回應，不改可攜 schema |
| 共用純邏輯 | [browse](../../src/shared/browse.ts)、[layouts](../../src/shared/layouts.ts)、[fieldGroups](../../src/shared/fieldGroups.ts)、[cellLists](../../src/shared/cellLists.ts)、[images](../../src/shared/images.ts)、[query](../../src/shared/query.ts)、[subtitles](../../src/shared/subtitles.ts)、[reader](../../src/shared/reader.ts)、[gallery](../../src/shared/gallery.ts) | 模式／樹分支、方案、欄位群組、版面清單走訪（R-368：唯一列舉專案所有元件清單的地方，刪欄位、群組、型別轉換、驗證、搜尋索引都經它）、格式、查詢、字幕解析、閱讀分頁及適應尺寸、圖庫尺寸與可見範圍模型 |
| 應用狀態／外框 | [App](../../src/ui/App.tsx)、[DesktopShell](../../src/ui/shell/DesktopShell.tsx)、[ProjectSettings](../../src/ui/settings/ProjectSettings.tsx) | snapshot／草稿／保存、側欄、搜尋入口與視窗控制 |
| 全域外觀／語言／圖示 | [ApplicationSettings](../../src/ui/settings/ApplicationSettings.tsx)、[themes](../../src/ui/themes/ThemeProvider.tsx)、[i18n](../../src/ui/i18n/index.ts)、[icons](../../src/ui/common/icons.tsx) | 主題／語言預覽與本機保存、共用 CSS 變數、介面翻譯；不改寫使用者資料 |
| 瀏覽與設定 | [BrowseWorkspace](../../src/ui/browse/BrowseWorkspace.tsx)（狀態與導覽）、[BrowseToolbar](../../src/ui/browse/BrowseToolbar.tsx)（工具列）、[BrowsePanel](../../src/ui/browse/BrowsePanel.tsx)（詳情面板）、[BrowseNav](../../src/ui/browse/BrowseNav.tsx)（返回／前進與路徑）、[FolderCards](../../src/ui/browse/FolderCards.tsx)（卡片格）、`useCardSettings`／`useTableColumns`（CARD 顯示設定保存、TABLE 欄位順序）、[TreeView](../../src/ui/browse/TreeView.tsx)、[FolderPanel](../../src/ui/panel/FolderPanel.tsx)（資料夾設定；網站匯入、欄位輸入、圖片分頁分別在 FolderSourceImport、FolderFieldInput、FolderImages） | 三模式、歷史、獨立右區、設定分頁；TREE 用 React Flow＋Dagre；排序在 `src/shared/browse.ts` 的 `sortRows` |
| CELL／內容 | [Card](../../src/ui/cells/Card.tsx)、[Editor](../../src/ui/editor/Editor.tsx)（狀態與畫布）、[EditorPalette](../../src/ui/editor/EditorPalette.tsx)（左側組件與欄位）、[EditorInspector](../../src/ui/editor/EditorInspector.tsx)（右側組件設定）、[FolderContent](../../src/ui/panel/FolderContent.tsx)（讀取資料夾內容、選頁）、[FolderPage](../../src/ui/panel/FolderPage.tsx)（資料夾頁骨架與各頁的區塊表）、[GamePage](../../src/ui/game/GamePage.tsx)（遊戲頁） | 共用編輯引擎、分開版面、各屬性內容；資料夾頁（遊戲、書籍、媒體）共用同一骨架，各頁只填區塊 |
| 統一媒體／音訊 | [MediaBrowser](../../src/ui/media/MediaBrowser.tsx)、[MediaViewer](../../src/ui/media/MediaViewer.tsx)、[MediaQueue](../../src/ui/media/MediaQueue.tsx)、[AudioViewer](../../src/ui/media/AudioViewer.tsx) | 跨層 `overview`、來源身分、來源分組與圖片／文件單來源清單；舊四分類以共用媒體頁相容讀取，保留單檔預覽。`audio-cover` 經 Explorer 核對檔案後由 Rust（`audio.rs`）讀取封面，播放器仍用 Video.js；影音由 [PlaybackProvider](../../src/ui/media/Playback.tsx) 在 App 外持有唯一工作階段、跨專案佇列與大小視窗呈現。轉換僅增可選的 mediaSourceCategory，保留舊內容模板與原始分類恢復入口 |
| 媒體／搜尋／通知 | [Gallery](../../src/ui/gallery/Gallery.tsx)、[Reader](../../src/ui/reader/Reader.tsx)、[VideoViewer](../../src/ui/video/VideoViewer.tsx)、[SearchDialog](../../src/ui/search/SearchDialog.tsx)、[Toasts](../../src/ui/notices/Toasts.tsx) | 相簿／閱讀器、Video.js、查詢 UI、右下通知；漫畫與小說閱讀器共用的按鍵／滾輪掛載在 [readerInput](../../src/ui/common/readerInput.ts) |
| 影片控制與本機音量 | [VideoControls](../../src/ui/video/VideoControls.tsx)、[useVideoAudio](../../src/ui/media/useVideoAudio.ts) | native video 操作、控制列、可選接續；本機音量經 WorkspaceStore 保存。main 的 `window:state` 另發布可見／最小化狀態，供播放器暫停與取消倒數 |
| 影片字幕設定畫面 | [VideoSubtitleSettings](../../src/ui/video/VideoSubtitleSettings.tsx) | 控制列內受控字幕群組、來源選擇、外觀／時間／編碼欄位；狀態、讀取／解析／保存由 VideoViewer 管理，選單留在播放器容器內 |
| 檔案總覽／文件 | [FileOverview](../../src/ui/files/FileOverview.tsx)、[DocumentViewer](../../src/ui/documents/DocumentViewer.tsx)、[archive](../../src/backend/archive.ts)、[zip](../../rust/core/src/zip.rs)、[foreign](../../rust/core/src/foreign.rs) | 已納管來源分頁／虛擬列、來源身分與生命週期；ZIP 受限直接讀取、RAR／7z 以編進程式的 libarchive（`rust/core/libarchive/`）在另一個低權限程序的記憶體內唯讀解出單張圖片、PDF 內建 viewer，原文件唯讀 |
| 影片／字幕樣式 | [video-player.css](../../src/ui/video/video-player.css) | 播放區、字幕、檔案列、控制列、設定與響應式規則集中於此；main.tsx 在共用 style.css 後、themes.css 前固定載入，主題仍持有色票及共用圓角覆蓋。播放器 JS 維持延遲載入 |

先 `rg -n "符號" 相關目錄`，再讀函式及呼叫端；不為定位一個問題全讀以上檔案。

## 儲存位置

外殼拒絕頁面的所有權限請求（全螢幕不經權限請求）、新視窗與離開主頁的導覽；內嵌頁框只能開自己的媒體網址。Reader 以 Fullscreen API 進入系統全螢幕，關閉時只釋放自己取得的全螢幕；狀態不寫入可攜資料。

| 位置 | 用途／權威 |
| --- | --- |
| 各受管資料夾 `.morph/folder.json`（舊版 `.media-viewer/` 雙相容） | 具版本／穩定 ID 的可攜記錄、屬性、覆寫及資產參照 |
| ROOT 的 `.morph/projects/<projectId>.json` | 可攜專案定義、欄位／版面與掃描邊界 |
| `.morph/` 內受管資產／字幕 | 以相對參照復原；不依賴舊絕對路徑 |
| userData（`%APPDATA%\morph`）的 `poc-projects.json`、`workspace-ui.json` | 本機連結登錄與 UI 偏好 |
| userData 的 `site-keys.json` | 網站金鑰（R-285），以作業系統保護加密，由 Rust 加解密（`rust/core/src/keys.rs`）；不進設定包與備份 |
| userData 的 `workspace-backups/` | 套用或還原設定前的本機設定備份，供「回到還原之前」 |
| userData 的 `search.sqlite`、`media-facts.sqlite`、`thumbnails/` | 可重建索引／快取；不得當可攜原值 |

實體欄位以 shared 契約及讀寫程式為準，避免另寫一份易失同步的 schema。值的語意見 [資料模型](FOLDER_PROJECT_MODEL.md)，損壞／清理／遷移見 [儲存安全](STORAGE_OPTIONS.md)。來源資料變更後更新 snapshot／畫面及索引，不要求重開應用。
