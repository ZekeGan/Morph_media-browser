# 需求清單

只放還沒結束的需求；完成並查收的需求刪除（內容在 [CHANGELOG](../CHANGELOG.md) 與 git 歷史）。核定規則由規格持有，按 [任務索引](README.md#按任務定位) 選讀；流程規則在 [CLAUDE.md](../CLAUDE.md)。`pnpm status` 依本頁印出狀態區塊。

**格式**：`- **R-編號** 標題 ｜大小｜風險｜資料影響｜領域：id（見 [areas.json](areas.json)）｜依賴：R-…｜取代：…`，下一行縮排寫補充（可省略）。

- **大小**：小／中／大。
- **風險**：一般／資料寫入／安全邊界（後兩者提交前獨立審查，同批合併審一次）。
- **資料影響**：無／設定（專案或本機設定）／新增欄位（選用，不升格式；畫面查收前標「暫定」）／改結構（升格式，附升級步驟、舊格式樣本與測試，需核定）。
- **狀態**就是所在的章節；編號從 R-201 起，不與歷史 R／T／UI-R 提案混用。

## 待你決定

## 待查收

- **R-627** Tauri 第②步：畫面改用 mediaUrl() 產生媒體網址，取代試點轉接腳本的網址改寫 ｜小｜一般｜無｜領域：core、cells、media、panel｜依賴：無
  驗收：Electron 版照常顯示縮圖、封面、影片與壓縮檔頁；Tauri 版不再改寫網址也能顯示

## 進行中

- **R-628** Tauri 第②步：Node 側車正式化，補齊試點缺的主程序功能 ｜大｜安全邊界｜無｜領域：core、game、media、metadata｜依賴：R-627
  只在 tauri-spike 分支。main.ts 與側車共用同一份啟動程式；補：啟動外部程式、網站金鑰加密（Rust 用 DPAPI）、影片縮圖（Rust 用 Windows 殼層縮圖）、關閉時等候進行中操作、未保存變更提示、單一執行個體、滑鼠側鍵、F12、拖入字幕（Tauri 拖放事件給路徑）。安全：每次啟動的 token、Host 標頭檢查、只聽 127.0.0.1、CORS 只允許 tauri.localhost；提交前獨立審查。資料沿用 C:\Users\User\AppData\Roaming\\morph，不搬家；Electron 版與 Tauri 版不可同時開。
  進度：2026-12-12 WIP 提交（未審查、未實機驗證）：spike/ 搬成 tauri/（app＝Rust 殼、sidecar＝Node），新增 electron/backend.ts 供 main.ts 與側車共用；Rust 編譯、側車打包、型別檢查通過。待做：① 實機啟動 Tauri 版逐項試；② 確認滑鼠側鍵（Rust 端未見）；③ 獨立代理安全審查；④ tsconfig 納入 tauri/sidecar、areas.json、pnpm stale、UI 測試、CHANGELOG，移到待查收。

- **R-621** 申請 SignPath 免費簽章：README 加程式碼簽章政策、GitHub Actions 發布與簽章流程 ｜中｜安全邊界｜無｜領域：core｜依賴：R-620
  進度：2026-12-10 README 簽章政策與 CI 發布流程完成，0.44.0-beta.1 由 CI 建置發布；SignPath 申請已送出，等審核。核准後：使用者建帳號＋兩步驟驗證、API 金鑰存成 GitHub Secret；發布流程加簽章步驟；恢復程序沙箱（R-SIGN）。
  使用者要做：GitHub／SignPath 開兩步驟驗證、到 signpath.org/apply 填表、每次簽章按核准。簽章順序：Morph.exe → 安裝檔與解除安裝程式。發行者顯示 SignPath Foundation。

## 已核定（未做）

- **R-630** Tauri 第②步：打包與發布改用 Tauri（NSIS 安裝檔＋可攜版），CI 與簽章政策同步 ｜中｜安全邊界｜無｜領域：core｜依賴：R-628、R-629
  只在 tauri-spike 分支。照 OPEN_DECISIONS「Electron 換 Tauri」的 SignPath 合規要點：不內嵌 WebView2 安裝程式、node.exe 與 sharp 只打包不簽、產品名／版本鎖定、不開自動檢查更新；README「What is signed」改寫。合併回 main 與第一個 Tauri 版發布前先問使用者。

- **R-629** Tauri 第②步：UI 測試框架改成也能經 CDP 驅動 Tauri 版 ｜大｜一般｜無｜領域：core｜依賴：R-628
  只在 tauri-spike 分支。tests/support/app.ts 加 Tauri 啟動方式；測試裡用 app.evaluate 改 Electron 對話框的地方改成經側車的測試開關。目標：pnpm test:ui:all 兩邊都能跑。

## 已登記（未核定）

- **R-625** 小說閱讀器預讀相鄰章節檔，換檔幾乎不用等 ｜小｜一般｜無｜領域：novel、reader｜依賴：R-624
  讀某檔時在背景先讀好下一個（與上一個）檔的內容暫存，換過去直接用。只預讀 MD 或小於某大小的檔（TXT／EPUB 可能很大）。先量換檔約 0.5 秒花在讀檔還是排版，排版為主時預讀效果有限，要另外處理。起因：R-624 換章時的等待。

- **R-617** 將具官方公開搜尋 API 的 URL 來源加入名稱搜尋（MangaDex、Kitsu、MangaUpdates、Google Books、Open Library、小説家になろう、Apple Music、Deezer、SteamGridDB、Wikidata、Wikimedia Commons） ｜中｜安全邊界｜無｜領域：metadata｜依賴：無
  依資料夾類型維持精簡預設勾選（2–4 個主力來源），其餘新增來源於設定的名稱搜尋來源清單供使用者自選；固定 host 白名單與現有安全邊界一致。不含需登入或無公開 JSON API 的來源（ExHentai、Pixiv、Hitomi.la、BOOTH、カクヨム、itch.io、Danbooru、E-Hentai）。

## 擱置

- **R-605** 資料夾與作品加入最愛功能 ｜中｜一般｜設定｜領域：browse、panel｜依賴：無
  可將任意資料夾或作品加入／取消最愛。細節（存放位置、篩選與入口、視覺展示方式）待後續討論；實作前必須先向使用者確認要如何展示。使用者決定擱置（2026-12-02）

- **R-416** RPG Maker XP/VX/Ace 存檔位置推算：存檔在遊戲根目錄而不是 Save 資料夾 ｜小｜安全邊界｜無｜領域：game｜依賴：無
  從 R-384 拆出。需要真實樣本確認存檔位置與檔名（Save*.rxdata／rvdata／rvdata2）才能做，使用者決定擱置（2026-11-17）

## 發行前關卡

- **R-SIGN 程式碼簽章**（發布正式版 1.0.0 前必做，到時提醒使用者；2026-12-10 起申請，準備工作見 R-620、R-621）：申請 SignPath Foundation 開源專案免費簽章（GitHub Actions 建置、SignPath 簽 Morph.exe、安裝檔、解除安裝程式與可攜版），打包流程改到 GitHub Actions，簽好的檔案附在 Release；同版恢復頁面程序沙箱（C-149 的 Beta 例外隨版本號自動結束，確認後刪掉那段程式與本項）。背景：未簽章的 Morph.exe 會被卡巴斯基注入 DLL，沙箱裡的頁面程序因此中止。
- **R-I18N 語系關卡**（每次發行必做）：自動檢查每次提交都跑；發行時只做英日文抽查本版新畫面，見 [執行關卡](architecture/IMPLEMENTATION.md#發行前文案與語系關卡)。母語審閱與授權審閱已於 2026-11-05 完成。

## 已知限制（不是需求）

每條行尾標「（領域：id｜確認：日期）」；該領域程式改動後 `pnpm stale` 會點名重看，首包大小由它和最近一次建置比對。

- 卡片上沒有直接編輯；編輯在資料夾設定，每個欄位各自寫入。（領域：cells、panel｜確認：2026-12-10）
- 窄版遊戲頁工具列（< 620px 篩選改為圖示選單）沒有自動化測試，只用截圖確認過寬版（game-actions-ui 的 620px 只檢查動作編輯器）。（領域：game｜確認：2026-12-01）
- 聲卡實際輸出、滑鼠側鍵實體裝置、其他平台與 Mac 原生啟動不在查收範圍；真實網站登入、遊戲／媒體變體需樣本，未知遊戲保留人工 ROOT／not-game，不重掃或清理真實收藏。（領域：media、detection｜確認：2026-12-10）
- 前端首包約 1.2 MB，啟動時連同預載共約 2.3 MB（主要是 React、Mantine 與五種語言的語系字典約 0.6 MB）；版面編輯器、文件檢視器與閱讀器都是用到才載入（R-503）。影片播放器仍隨背景播放一起在啟動時載入：改成延後載入後，壞掉影片的錯誤說明不再出現，原因未查。語系只載入目前語言要改建置流程，暫不處理。（領域：core｜確認：2026-12-10）
- 大型資料夾：10,000 個檔案首頁 96 筆約 0.2 秒；一次列出全部約 2 秒（介面不這樣呼叫）。檔案清單依大小或日期排序時，第一批要等整個資料夾的大小與時間都讀完才回來（R-492），硬碟或網路磁碟上的大型資料夾會比較慢出現；改看別的資料夾時這次讀取會停止，切回 1 分鐘內不重讀（R-504）。1 分鐘內檔案內容變大變小但沒有增刪檔名時，排序可能還照舊的大小，顯示的大小是新的。（領域：files、media｜確認：2026-12-10）

<a id="已交付"></a>
<a id="待實作"></a>
<a id="待查收"></a>
<a id="待查收與限制"></a>
<a id="統一媒體工作區執行順序"></a>
<a id="歷史驗證入口"></a>
