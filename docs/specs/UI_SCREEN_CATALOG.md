# 畫面定位索引

S 編號包含區域／彈窗／覆蓋層，不是獨立頁面數量，也不是 WORK_ITEMS 的實施步驟編號。這裡只提供定位，不重複維護布局、進度或功能清單；沿用現有三套主題。共用殼 → 三模式中央區＋獨立右區 → 設定／媒體覆蓋層。

| ID | 區域 | 程式入口 | 行為主文件 |
| --- | --- | --- | --- |
| S-01 | 首頁／專案側欄 | DesktopShell、App | [外框與專案](SHELL_AND_PROJECTS.md) |
| S-02 | 新建／掃描 | CreateProjectDialog、`src-tauri/core/src/library/scan.rs` | [外框與專案](SHELL_AND_PROJECTS.md)、[儲存](../architecture/STORAGE_OPTIONS.md) |
| S-03 | CARD | BrowseWorkspace、Card | [瀏覽](BROWSE.md)、[編輯器](EDITOR_DESIGN.md) |
| S-04 | TREE | TreeView | [瀏覽](BROWSE.md) |
| S-05 | TABLE／LIST | BrowseWorkspace | [瀏覽](BROWSE.md) |
| S-06 | 資料夾設定（詳情面板內） | FolderPanel、BrowsePanel | [詳情面板](DETAIL_PANEL.md#資料夾設定)、[資料模型](../architecture/FOLDER_PROJECT_MODEL.md) |
| S-07 | CELL 編輯器 | Editor、src/shared/layouts | [編輯器](EDITOR_DESIGN.md)、[CELL](CELL_CATALOG.md) |
| S-08 | 應用程式設定／專案設定 | ApplicationSettings、ProjectSettings | [全域外觀與語言](UI_RULES.md#全域外觀與語言)、[外框與專案](SHELL_AND_PROJECTS.md) |
| S-09 | 搜尋跳窗 | SearchDialog、`src-tauri/core/src/search.rs` | [搜尋](SEARCH_DESIGN.md) |
| S-10 | 問題／復原／重連 | App、`src-tauri/core/src/library/` | [儲存](../architecture/STORAGE_OPTIONS.md) |
| S-11 | 清理預覽／結果 | App、`src-tauri/core/src/library/cleanup.rs` | [儲存](../architecture/STORAGE_OPTIONS.md) |
| S-12 | 漫畫內容 | FolderContent、Gallery | [漫畫](MANGA_VIEWER_DESIGN.md) |
| S-13 | 漫畫閱讀器 | Reader | [漫畫](MANGA_VIEWER_DESIGN.md) |
| S-14 | 遊戲內容／動作設定 | GamePage、GameActions | [遊戲](GAME_VIEWER_DESIGN.md) |
| S-15 | 圖片瀑布流／列表 | MediaBrowser、Gallery | [相簿](ALBUM_VIEWER_DESIGN.md) |
| S-16 | 圖片檢視覆蓋層 | MediaViewer、Reader | [相簿](ALBUM_VIEWER_DESIGN.md) |
| S-17 | 影片／字幕設定 | Playback、VideoViewer | [影片](VIDEO_VIEWER_DESIGN.md) |
| S-18 | 共用媒體瀏覽／來源分組 | MediaBrowser、Gallery | [檔案](FILES.md#詳情面板的檔案列表) |
| S-19 | 跨專案影音佇列／迷你播放器 | Playback、AudioViewer、VideoViewer | [媒體檢視與播放](MEDIA_PLAYBACK.md#跨專案影音佇列與迷你播放器) |

實際檔案連結見 [架構](../architecture/ARCHITECTURE.md)。原 ASCII 線框與當時狀態見 [封存原稿](../history/agent-docs-before-cleanup.md#ui-screen-catalog)，不是現行規格。
