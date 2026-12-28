# 現況架構與定位

> 最後確認：2026-12-29（R-803,R-805,R-806）。模組責任、資料流與安全邊界；改動模組責任或資料流時同批更新本頁的圖。

依目前程式整理；版本與依賴查 package.json。此頁持有名稱、資料流、安全邊界與儲存位置；各模組的檔案與責任在 [模組與入口](MODULES.md)，功能規格由 [任務索引](../README.md) 導向。各規格裡的「main」「主程序」都是指 Rust 後端（`src-tauri/`）。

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

行程邊界與模組：只有 Rust 後端（`src-tauri/`）碰檔案系統，每個模組的責任見 [按問題找入口](MODULES.md#按問題找入口)。`src/shared/`（型別與純邏輯）由 renderer 與測試共用。兩層之間的引用方向由 `scripts/check-layers.mjs` 在提交前檢查（`src/ui/` 不引用 Node 內建模組，`src/shared/` 不引用 `src/ui/`、Node、React、Mantine）。renderer 的 `src/ui/` 依功能分資料夾，名稱對應 [領域登錄表](../areas.json)（`browse/`、`panel/`、`editor/`、`media/`、`video/` 等；共用元件在 `common/`，全域樣式在 `styles/`，主題與語系在 `themes/`、`i18n/`）；功能專屬的 css 與元件放在同一資料夾，`App.tsx`、`main.tsx` 留在 `src/ui/` 根目錄。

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

本機媒體伺服器（`src-tauri/core/src/media_server/mod.rs`）只聽 127.0.0.1（三個埠：`media_port`、專供頁面解碼的 `decode_port`，以及供閱讀器原圖短期快取的 `view_port`，後兩個只給檔案、不給縮圖與封面），每個請求都檢查 Host（防 DNS rebinding）與每次啟動產生的 media token，並驗證 Origin；資料夾是否可讀（身分、連結、受保護的遊戲）每個請求問一次磁碟，結果只在這個請求裡用（`library/row.rs` 的 `Readable`），不留給下一個，取用的每個檔案仍各自檢查；內嵌頁框（PDF 等）讀得到自己的媒體網址也不能呼叫 Tauri IPC。所有 Tauri 指令都先以 `verify_main_window` 核對主視窗與受信任來源，再把請求讀成 `requests.rs` 的型別，讀不成就拒絕。設定隱藏只接受 `.morph`／`.media-viewer` 資料夾；遊戲辨識與每個資料夾的內容統計全部唯讀；掃描、邊界判斷、隱藏屬性與記錄寫入都在 `src-tauri/core/src/library`，每次寫入前重驗路徑沒有離開專案、沒有經過連結。

視窗先開，Rust 後端於背景執行緒同步啟動：media token 與三個本機媒體埠直接寫入最上層頁面的啟動腳本，頁面待 `backend_ready` 完成後開始請求，在那之前畫面是 `StartScreen`、內嵌頁框一律不能連網。縮小約 30 秒後 WebView2 休眠（`src-tauri/src/sleep.rs`），播放中不休眠。視窗還開著但沒人用時（切到別的程式 15 秒，或 2 分鐘沒有滑鼠與鍵盤動作），頁面請 WebView2 放掉暫存的記憶體，回來時恢復；播放中、閱讀器或播放器開著、焦點在 PDF 時不做（`src/ui/common/memoryTrim.ts`）。資料在 `%APPDATA%\morph`，與舊版共用並以獨佔 `lockfile` 互斥，不能同時開；結束時先停止掃描並等所有寫檔完成才釋放 `lockfile`。

收藏的回答只含頁面手上那一版之後有變的部分（R-699）：`adapter.js` 送出版本、`Library::with_news` 回答差異（版本對不上時整份），`adapter.js` 再拼回完整的 snapshot，畫面程式一律拿到整份。只寫一個資料夾記錄的修改重讀那一筆；影響範圍、保護、身分或多個資料夾的才完整掃描。切回視窗時由 `stamps.rs` 比對修改時間決定要不要掃描（R-700）；理由與例外見 [C-157](../decisions/2026-12.md#c-157搜尋索引只在記憶體畫面只收有變的資料切回視窗有變才掃描2026-12-23)。

滑鼠側鍵由 `adapter.js` 從頁面的 mouseup 經 `desktop.onFolderNavigation` 傳入工作區，並取消側鍵的 DOM 預設動作。BrowseWorkspace 再檢查命中區域、可見浮層與忙碌狀態，最後仍經 `visit` 驗證目的地；此通知不授予讀寫路徑權限。訂閱隨工作區卸載清除。

## 按問題找入口

各模組的主要檔案、符號與責任在 [模組與入口](MODULES.md#按問題找入口)。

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
