# 現況架構與定位

> 最後確認：2026-12-22（R-681,R-685,R-686,R-688）。模組責任、資料流與安全邊界；改動模組責任或資料流時同批更新本頁的圖。

依目前程式整理；版本與依賴查 package.json。此頁只持有模組責任，功能規格由 [任務索引](../README.md) 導向。各規格裡的「main」「主程序」都是指 Rust 後端（`src-tauri/`）。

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

資料夾（C-154、R-664）：所有前端 TypeScript 在 `src/`——`src/ui/` 畫面、`src/shared/` 共用型別與純邏輯；`src-tauri/` 是 Tauri 外殼與 Rust 後端（`src-tauri/core/`）。畫面建置到 `src-tauri/dist`，安裝檔在 `.output/`。

行程邊界與模組：只有 Rust 後端（`src-tauri/`）碰檔案系統，每個模組的責任見下方「按問題找入口」。`src/shared/`（型別與純邏輯）由 renderer 與測試共用。兩層之間的引用方向由 `scripts/check-layers.mjs` 在提交前檢查（`src/ui/` 不引用 Node 內建模組，`src/shared/` 不引用 `src/ui/`、Node、React、Mantine）。renderer 的 `src/ui/` 依功能分資料夾，名稱對應 [領域登錄表](../areas.json)（`browse/`、`panel/`、`editor/`、`media/`、`video/` 等；共用元件在 `common/`，全域樣式在 `styles/`，主題與語系在 `themes/`、`i18n/`）；功能專屬的 css 與元件放在同一資料夾，`App.tsx`、`main.tsx` 留在 `src/ui/` 根目錄。

```mermaid
flowchart TB
  R["renderer · src/ui/<br/>App · DesktopShell · BrowseWorkspace<br/>Editor · FolderPanel · Viewers"]
  P["adapter.js<br/>window.media · explorer · desktop"]
  M["Rust shell & core · src-tauri/<br/>library · explorer_dispatch · media_server<br/>game · search · settings · sources · backup"]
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
  P <-->|"Tauri IPC + loopback HTTP"| M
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
`src/ui/main.tsx → PlaybackProvider → App → DesktopShell / BrowseWorkspace → window.media / explorer / desktop → adapter.js → src-tauri/src/commands.rs → src-tauri/core/`

Renderer 負責畫面、草稿與互動；`src-tauri/adapter.js` 只暴露受控 API；Rust 外殼與 `src-tauri/core` 驗證請求與呼叫來源、執行檔案及系統操作。頁面在 WebView2 的程序沙箱裡，沒有 Node；Tauri 只給它操作自己視窗的權限（`src-tauri/capabilities/default.json`）。不能讓 renderer 任意讀路徑、執行命令或繞過後端的身分／邊界檢查。唯一由畫面帶入的檔案是拖入字幕：路徑由 WebView2 直接交給 Rust 外殼，renderer 只能交出 File，看不到也無法指定路徑字串。

所有後端邏輯皆實作於 `src-tauri/core`（不依賴 Tauri，用 `pnpm test:rust` 單獨測試），由外殼（`src-tauri/src/`）直接在同一個程序裡啟動並呼叫。外殼照 Tauri 的慣例：`main.rs` 只是進入點，`lib.rs` 組起整個程式，`startup.rs` 開後端，`window.rs` 建視窗並限制頁面能做的事，`commands.rs` 是頁面可呼叫的全部指令，`native.rs` 是對話框與系統操作，`media_panel.rs` 是 Windows 的媒體控制面板與媒體鍵（R-707）（R-660～R-664 已完全移除 Node 側車與打包內的 `node.exe`）。寫檔只在兩個地方：收藏的記錄由 `src-tauri/core/src/library` 讀寫（R-645），程式自己的檔案（設定、金鑰、備份、縮圖快取）由 `files`、`settings`、`keys`、`backup`、`thumb_cache`（R-644、R-646）。跨多筆記錄的修改先存副本與「未完成」清單，中途停止時下次啟動自動復原（規則見 [STORAGE_OPTIONS](STORAGE_OPTIONS.md#中途停止時的復原)）。單元測試沒有視窗，改由 `src-tauri/core/src/main.rs` 編出的 `morph-core.exe` 回答同樣的訊息：

```mermaid
flowchart LR
  R["renderer · src/ui/<br/>(WebView2)"]
  A["adapter.js<br/>window.media · explorer · desktop"]
  H["Rust shell · src-tauri/src<br/>commands · window · startup & lockfile · dialogs<br/>Windows media panel & media keys (R-707)"]
  C["src-tauri/core<br/>HTTP media server · thumbnail queue & warm · file ranges · audio tags & covers<br/>ZIP · MKV subtitles · novels · folder contents<br/>collection records · scan · clean-up · export · backup<br/>game detection · hidden attribute<br/>search index · album facts (SQLite)<br/>website sources (HTTPS)<br/>settings · website keys (DPAPI)"]
  X["second morph.exe<br/>libarchive: RAR · 7z"]
  R <--> A
  A -->|"HTTP 127.0.0.1<br/>media & decode ports + media token (R-662)"| H
  A <-->|"Tauri IPC: startup, workspace, window:close, library & explorer, page decode (R-660..R-663)<br/>library answers carry only what is new (R-699)"| H
  H --> C
  C --> Rec[("Portable records<br/>source of truth")]
  C <-->|"pipes"| X
```

本機媒體伺服器（`src-tauri/core/src/media_server/mod.rs`）只聽 127.0.0.1（三個埠：`media_port`、專供頁面解碼的 `decode_port`，以及供閱讀器原圖短期快取的 `view_port`，後兩個只給檔案、不給縮圖與封面），每個請求都檢查 Host（防 DNS rebinding）與每次啟動產生的 media token，並驗證 Origin；內嵌頁框（PDF 等）讀得到自己的媒體網址也不能呼叫 Tauri IPC。所有 Tauri 指令都先以 `verify_main_window` 核對主視窗與受信任來源，再把請求讀成 `requests.rs` 的型別，讀不成就拒絕。設定隱藏只接受 `.morph`／`.media-viewer` 資料夾；遊戲辨識與每個資料夾的內容統計全部唯讀；掃描、邊界判斷、隱藏屬性與記錄寫入都在 `src-tauri/core/src/library`，每次寫入前重驗路徑沒有離開專案、沒有經過連結。

視窗先開，Rust 後端於背景執行緒同步啟動：media token 與三個本機媒體埠直接寫入最上層頁面的啟動腳本，頁面待 `backend_ready` 完成後開始請求，在那之前畫面是 `StartScreen`、內嵌頁框一律不能連網。縮小約 30 秒後 WebView2 休眠（`src-tauri/src/sleep.rs`），播放中不休眠。視窗還開著但沒人用時（切到別的程式 15 秒，或 2 分鐘沒有滑鼠與鍵盤動作），頁面請 WebView2 放掉暫存的記憶體，回來時恢復；播放中、閱讀器或播放器開著、焦點在 PDF 時不做（`src/ui/common/memoryTrim.ts`）。資料在 `%APPDATA%\morph`，與舊版共用並以獨佔 `lockfile` 互斥，不能同時開；結束時先停止掃描並等所有寫檔完成才釋放 `lockfile`。

收藏的回答只含頁面手上那一版之後有變的部分（R-699）：`adapter.js` 送出版本、`Library::with_news` 回答差異（版本對不上時整份），`adapter.js` 再拼回完整的 snapshot，畫面程式一律拿到整份。只寫一個資料夾記錄的修改重讀那一筆；影響範圍、保護、身分或多個資料夾的才完整掃描。切回視窗時由 `stamps.rs` 比對修改時間決定要不要掃描（R-700）；理由與例外見 [C-157](../decisions/2026-12.md#c-157搜尋索引只在記憶體畫面只收有變的資料切回視窗有變才掃描2026-12-23)。

滑鼠側鍵由 `adapter.js` 從頁面的 mouseup 經 `desktop.onFolderNavigation` 傳入工作區，並取消側鍵的 DOM 預設動作。BrowseWorkspace 再檢查命中區域、可見浮層與忙碌狀態，最後仍經 `visit` 驗證目的地；此通知不授予讀寫路徑權限。訂閱隨工作區卸載清除。

## 按問題找入口

| 範圍 | 主要檔案／符號 | 責任 |
| --- | --- | --- |
| 啟動／IPC／協定／系統操作 | [lib](../../src-tauri/src/lib.rs)、[commands](../../src-tauri/src/commands.rs)、[startup](../../src-tauri/src/startup.rs)、[window](../../src-tauri/src/window.rs)、[native](../../src-tauri/src/native.rs)、[media_panel](../../src-tauri/src/media_panel.rs)、[adapter](../../src-tauri/adapter.js)、[app_data](../../src-tauri/core/src/app_data.rs)（R-663、R-664：全數由 Rust 外殼執行，已移除 Node 側車） | 視窗、userData 啟動遷移與互斥鎖、來源驗證、原生對話框、受控媒體串流 |
| IPC 請求檢查與 library 分派 | [requests](../../src-tauri/core/src/requests.rs)、[library_dispatch](../../src-tauri/core/src/library_dispatch.rs)（R-660） | 每個 IPC 入口先驗證呼叫來源（主視窗與受信任來源），再把請求讀成 `requests.rs` 的型別（動作、欄位、型別與筆數上限只寫在這裡；`pnpm types:rust` 由它產生畫面用的 `src/shared/requests.ts`，兩邊不同時 Rust 測試失敗），分派以窮舉的 `match` 處理，新增動作漏了處理就編譯不過；巢狀內容由寫入端驗證。`library:request` 的 34 種請求由 Rust 外殼直接轉成 `library`、`backup` 與原生對話框呼叫，資料夾選擇以短期代號交給 renderer；`tests/support/` 的測試輔助程式亦直接呼叫 `morph-core` |
| 專案與可攜記錄 | [library](../../src-tauri/core/src/library/mod.rs) | 已連結的專案、記錄與狀態；一次只做一個修改，讀取與取消不必等它。同層模組：[狀態](../../src-tauri/core/src/library/state.rs)、[掃描](../../src-tauri/core/src/library/scan.rs)、[磁碟有沒有變](../../src-tauri/core/src/library/stamps.rs)、[專案設定](../../src-tauri/core/src/library/project.rs)、[單一資料夾](../../src-tauri/core/src/library/row.rs)、[畫面的記錄修改](../../src-tauri/core/src/library/edits.rs)、[遊戲按鈕與外部程式](../../src-tauri/core/src/library/targets.rs)、[外來資料](../../src-tauri/core/src/library/imports.rs)、[可開啟的檔案](../../src-tauri/core/src/library/served.rs)（以上 R-646）、[清理與復原](../../src-tauri/core/src/library/cleanup.rs)、[移除](../../src-tauri/core/src/library/removal.rs)、[欄位維護](../../src-tauri/core/src/library/fields.rs)、[匯出匯入](../../src-tauri/core/src/library/export.rs)；移除與欄位維護共用 [maintenance](../../src-tauri/core/src/library/maintenance.rs) 的副本、回滾與中斷復原 |
| 讀寫單一記錄／路徑 | [record_files](../../src-tauri/core/src/library/record_files.rs)、[folder](../../src-tauri/core/src/folder.rs) | 資料目錄的位置與改名、讀取即升級、檢查版本後原子替換並留 `.bak`、路徑範圍與連結檢查、隱藏目錄 |
| 媒體／縮圖／字幕／遊戲動作 | [explorer_dispatch](../../src-tauri/core/src/explorer_dispatch/mod.rs)、[media_server](../../src-tauri/core/src/media_server/mod.rs)、[embedded_subtitles](../../src-tauri/core/src/embedded_subtitles.rs)、[subtitles_text](../../src-tauri/core/src/subtitles_text.rs)（R-661～R-663：全部 `explorer:request`、`explorer:subtitleDrop`、7 條本機媒體 HTTP 路由與閒置預產縮圖皆由 Rust 外殼直接提供） | 內容列表、檔案總覽、搜尋索引同步與查詢、專輯標籤與統計、小說／漫畫壓縮檔讀取、Range 媒體串流／縮圖佇列／閒置預產／雙埠解碼、外掛與內嵌字幕快取與讀取、遊戲動作啟動、網站金鑰與外部資料預覽套用 |
| 遊戲辨識 | [game](../../src-tauri/core/src/game.rs)、[scan](../../src-tauri/core/src/scan.rs) | 有限探測、證據與 ROOT 邊界 |
| 遊戲附加功能 | [game_extras](../../src-tauri/core/src/game_extras.rs)、[renpy](../../src-tauri/core/src/renpy.rs)、[targets](../../src-tauri/core/src/library/targets.rs)（R-646） | Steam App ID、商店網址、依引擎推算存檔資料夾、附帶程式與說明書建議（R-305～R-310），全部唯讀；由 `explorer_dispatch` 的 gameExtras／gameAvailability（R-409，卡片上多個遊戲的附加按鈕可用性，一次最多 60 筆、不偵測引擎）／runExtra 等請求呼叫。直接啟動的 EXE 結束時，Rust 把遊玩時間寫進本機設定（不進可攜記錄） |
| 搜尋索引 | [search](../../src-tauri/core/src/search.rs)、[query](../../src-tauri/core/src/query.rs) | 記憶體裡的 SQLite、子字串比對、查詢語法、分頁；每次啟動重建，不寫檔案。每個資料夾有哪些可搜尋的值由 [library/index](../../src-tauri/core/src/library/index.rs) 從收藏的狀態決定，只寫有變的資料夾 |
| 卡片的專輯與影片資料 | [facts](../../src-tauri/core/src/facts.rs)、[audio](../../src-tauri/core/src/audio.rs) | 音訊與影片數、標籤、總長度；可重建的 SQLite |
| 本機 UI 設定 | [settings](../../src-tauri/core/src/settings/mod.rs) | 群組／排序／窗格／偏好；`valid` 驗證、`package` 管設定包的允許清單與合併、`format` 管版本；寫檔在 [files](../../src-tauri/core/src/files.rs)（先寫暫存檔再換名，前一份留成 `.bak`） |
| 備份 | [backup](../../src-tauri/core/src/backup.rs) | 建立、列出、複製、刪除備份資料夾、讀 `backup.json`、協調各專案匯出匯入與設定包還原（[library/export](../../src-tauri/core/src/library/export.rs)） |
| 網站金鑰 | [keys](../../src-tauri/core/src/keys.rs) | 以 Windows 帳號的 DPAPI 與 AES-GCM 加密，格式與舊版相同；只有向該網站送請求時才取出 |
| 外部來源 | [sources](../../src-tauri/core/src/sources/mod.rs) | [分類註冊](../../src/shared/sources.ts)決定網址屬於哪個網站；[net](../../src-tauri/core/src/sources/net.rs) 是唯一的對外連線（時間、大小、重試、私有位址檢查 R-334），[site](../../src-tauri/core/src/sources/site.rs) 限制每站的固定主機，其餘檔案是各網站、名稱搜尋與網頁讀取。測試用 [network](../../tests/support/network.ts) 代替網路 |
| 契約與驗證 | [model](../../src/shared/model.ts)（R-369／R-667：重新匯出 [modelTypes](../../src/shared/modelTypes.ts) 型別與上限、[modelCells](../../src/shared/modelCells.ts) 組件輔助）、[explorer](../../src/shared/explorer.ts)、[workspace](../../src/shared/workspace.ts) | 型別定義；記錄與 IPC 寫入前驗證已全部移交 Rust（`src-tauri/core/src/records/check.rs`、`requests.rs`），測試經 [records](../../tests/support/records.ts) 直接問 Rust |
| 操作通知契約 | [notifications](../../src/shared/notifications.ts)、[Toasts](../../src/ui/notices/Toasts.tsx) | main／Explorer 以完成數與問題數建立通知等級；App 接收 notice，例外明確標為 error；Toasts 負責標題、角色及收起時機。專案匯出、清理等操作的顯示文字由 main 組合；均屬瞬時回應，不改可攜 schema |
| 共用純邏輯 | [browse](../../src/shared/browse.ts)、[layouts](../../src/shared/layouts.ts)、[fieldGroups](../../src/shared/fieldGroups.ts)、[cellLists](../../src/shared/cellLists.ts)、[query](../../src/shared/query.ts)、[subtitles](../../src/shared/subtitles.ts)、[reader](../../src/shared/reader.ts)、[gallery](../../src/shared/gallery.ts) | 模式／樹分支、方案、欄位群組、版面清單走訪（R-368：唯一列舉專案所有元件清單的地方，刪欄位、群組、型別轉換、驗證、搜尋索引都經它）、格式、查詢、字幕解析、閱讀分頁及適應尺寸、圖庫尺寸與可見範圍模型 |
| 應用狀態／外框 | [App](../../src/ui/App.tsx)、[DesktopShell](../../src/ui/shell/DesktopShell.tsx)、[ProjectSettings](../../src/ui/settings/ProjectSettings.tsx) | snapshot／草稿／保存、側欄、搜尋入口與視窗控制 |
| 全域外觀／語言／圖示 | [ApplicationSettings](../../src/ui/settings/ApplicationSettings.tsx)、[themes](../../src/ui/themes/ThemeProvider.tsx)、[i18n](../../src/ui/i18n/index.ts)、[icons](../../src/ui/common/icons.tsx) | 主題／語言預覽與本機保存、共用 CSS 變數、介面翻譯；不改寫使用者資料 |
| 瀏覽與設定 | [BrowseWorkspace](../../src/ui/browse/BrowseWorkspace.tsx)（狀態與導覽）、[BrowseToolbar](../../src/ui/browse/BrowseToolbar.tsx)（工具列）、[BrowsePanel](../../src/ui/browse/BrowsePanel.tsx)（詳情面板）、[BrowseNav](../../src/ui/browse/BrowseNav.tsx)（返回／前進與路徑）、[FolderCards](../../src/ui/browse/FolderCards.tsx)（卡片格）、`useCardSettings`／`useTableColumns`（CARD 顯示設定保存、TABLE 欄位順序）、`panelMotion`（右區滑動）、[TreeView](../../src/ui/browse/TreeView.tsx)、[FolderPanel](../../src/ui/panel/FolderPanel.tsx)（資料夾設定；網站匯入、欄位輸入、圖片分頁分別在 FolderSourceImport、FolderFieldInput、FolderImages） | 三模式、歷史、獨立右區、設定分頁；TREE 用 React Flow，佈局自行計算；排序在 `src/shared/browse.ts` 的 `sortRows` |
| CELL／內容 | [Card](../../src/ui/cells/Card.tsx)、[Editor](../../src/ui/editor/Editor.tsx)（狀態與操作）、`EditorToolbar`（上方列）、`EditorCanvas`（畫布）、`EditorDialogs`（確認與命名視窗）、[EditorPalette](../../src/ui/editor/EditorPalette.tsx)（左側組件與欄位）、[EditorInspector](../../src/ui/editor/EditorInspector.tsx)（右側組件設定）、[FolderContent](../../src/ui/panel/FolderContent.tsx)（讀取資料夾內容、選頁）、[FolderPage](../../src/ui/panel/FolderPage.tsx)（資料夾頁骨架與各頁的區塊表）、[GamePage](../../src/ui/game/GamePage.tsx)（遊戲頁） | 共用編輯引擎、分開版面、各屬性內容；資料夾頁（遊戲、書籍、媒體）共用同一骨架，各頁只填區塊 |
| 統一媒體／音訊 | [MediaBrowser](../../src/ui/media/MediaBrowser.tsx)、[MediaViewer](../../src/ui/media/MediaViewer.tsx)、[MediaQueue](../../src/ui/media/MediaQueue.tsx)、[AudioViewer](../../src/ui/media/AudioViewer.tsx) | 跨層 `overview`、來源身分、來源分組與圖片／文件單來源清單；`audio-cover` 經 Explorer 核對檔案後由 Rust（`audio.rs`）讀取封面，播放器仍用 Video.js；影音由 [PlaybackProvider](../../src/ui/media/Playback.tsx) 在 App 外持有唯一工作階段、跨專案佇列與大小視窗呈現。|
| 媒體／搜尋／通知 | [Gallery](../../src/ui/gallery/Gallery.tsx)、[Reader](../../src/ui/reader/Reader.tsx)、[VideoViewer](../../src/ui/video/VideoViewer.tsx)、[SearchDialog](../../src/ui/search/SearchDialog.tsx)、[Toasts](../../src/ui/notices/Toasts.tsx) | 相簿／閱讀器、Video.js、查詢 UI、右下通知；閱讀器與播放器的主檔只留狀態與操作，畫面各區是同資料夾的 `Reader*`、`Novel*`、`Video*`；漫畫與小說閱讀器共用的按鍵／滾輪掛載在 [readerInput](../../src/ui/common/readerInput.ts) |
| 影片控制與本機音量 | [VideoControls](../../src/ui/video/VideoControls.tsx)、[useVideoAudio](../../src/ui/media/useVideoAudio.ts) | native video 操作、控制列、可選接續；本機音量存在本機 UI 設定。外殼的 `window:state` 另發布可見／最小化狀態，供播放器暫停與取消倒數 |
| 影片字幕設定畫面 | [VideoSubtitleSettings](../../src/ui/video/VideoSubtitleSettings.tsx) | 控制列內受控字幕群組、來源選擇、外觀／時間／編碼欄位；狀態、讀取／解析／保存由 VideoViewer 管理，選單留在播放器容器內 |
| 檔案總覽／文件 | [FileOverview](../../src/ui/files/FileOverview.tsx)、[DocumentViewer](../../src/ui/documents/DocumentViewer.tsx)、[zip](../../src-tauri/core/src/zip.rs)、[foreign](../../src-tauri/core/src/foreign.rs) | 已納管來源分頁／虛擬列、來源身分與生命週期；ZIP 受限直接讀取、RAR／7z 以編進程式的 libarchive（`src-tauri/core/libarchive/`）在另一個低權限程序的記憶體內唯讀解出單張圖片、PDF 內建 viewer，原文件唯讀 |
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
| userData 的 `site-keys.json` | 網站金鑰（R-285），以作業系統保護加密，由 Rust 加解密（`src-tauri/core/src/keys.rs`）；不進設定包與備份 |
| userData 的 `workspace-backups/` | 套用或還原設定前的本機設定備份，供「回到還原之前」 |
| userData 的 `errors.log`、`errors.old.log` | 錯誤紀錄（R-690，`src-tauri/core/src/error_log.rs`）：後端回報的失敗、畫面沒接住的錯誤與當掉的位置，一行一筆；各約 256 KB 為上限，只留在本機，網址的查詢部分不寫 |
| userData 的 `media-facts.sqlite`、`thumbnails/` | 可重建索引／快取；不得當可攜原值 |

實體欄位以 shared 契約及讀寫程式為準，避免另寫一份易失同步的 schema。值的語意見 [資料模型](FOLDER_PROJECT_MODEL.md)，損壞／清理／遷移見 [儲存安全](STORAGE_OPTIONS.md)。來源資料變更後更新 snapshot／畫面及索引，不要求重開應用。
