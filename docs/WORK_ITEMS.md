# 需求清單

只放還沒結束的需求；完成並查收的需求刪除（內容在 [CHANGELOG](../CHANGELOG.md) 與 git 歷史）。核定規則由規格持有，按 [任務索引](README.md#按任務定位) 選讀；流程規則在 [CLAUDE.md](../CLAUDE.md)。`pnpm status` 依本頁印出狀態區塊。

**格式**：`- **R-編號** 標題 ｜大小｜風險｜資料影響｜領域：id（見 [areas.json](areas.json)）｜依賴：R-…｜取代：…`，下一行縮排寫補充（可省略）。

- **大小**：小／中／大。
- **風險**：一般／資料寫入／安全邊界（後兩者提交前獨立審查，同批合併審一次）。
- **資料影響**：無／設定（專案或本機設定）／新增欄位（選用，不升格式；畫面查收前標「暫定」）／改結構（升格式，附升級步驟、舊格式樣本與測試，需核定）。
- **狀態**就是所在的章節；編號從 R-201 起，不與歷史 R／T／UI-R 提案混用。

## 待你決定

## 待查收

- **R-679** 全來源通用極端情境／混沌契約測試套件（19 搜尋＋27 預覽來源）與一鍵實站抽測矩陣 ｜中｜安全邊界｜無｜領域：metadata｜依賴：無
  驗收：typecheck/lint/format/check:static 4/4；pnpm test:rust 71/71；pnpm test 507/507（含 source-chaos.test.ts 全來源混沌與 media-facts.test.ts SQLite 快取）；pnpm test:ui:changed 22/22；獨立安全審查 4 項全修正並重測通過

- **R-678** 專輯曲目標籤與總長度持久化 SQLite 快取（facts.db track_tags 表，檔案無變動時免掃描秒出） ｜中｜一般｜無｜領域：media｜依賴：無
  驗收：typecheck/lint/format/check:static 4/4；pnpm test:rust 71/71；pnpm test 507/507（含 source-chaos.test.ts 全來源混沌與 media-facts.test.ts SQLite 快取）；pnpm test:ui:changed 22/22；獨立安全審查 4 項全修正並重測通過

- **R-677** MusicBrainz 多版本專輯降為 2 請求、1500ms 節流與 25s 退避、封面下載重試與限流冷卻倒數提示 ｜中｜安全邊界｜無｜領域：metadata｜依賴：無
  驗收：typecheck/lint/format/check:static 4/4；pnpm test:rust 71/71；pnpm test 507/507（含 source-chaos.test.ts 全來源混沌與 media-facts.test.ts SQLite 快取）；pnpm test:ui:changed 22/22；獨立安全審查 4 項全修正並重測通過

- **R-676** 來源搜尋輸入列與候選清單窄寬版面修正（獨立滿寬輸入框、不截斷來源徽章、兩行候選卡） ｜小｜一般｜無｜領域：metadata｜依賴：無
  驗收：typecheck/lint/format/check:static 4/4；pnpm test:rust 71/71；pnpm test 507/507（含 source-chaos.test.ts 全來源混沌與 media-facts.test.ts SQLite 快取）；pnpm test:ui:changed 22/22；獨立安全審查 4 項全修正並重測通過

- **R-675** 三態背景播放列（44px 底部零遮擋控制列，音樂與影片共用）與獨立浮動「已取代佇列」復原膠囊 ｜中｜一般｜無｜領域：media｜依賴：無
  驗收：typecheck/lint/format/check:static 4/4；pnpm test:rust 71/71；pnpm test 507/507（含 source-chaos.test.ts 全來源混沌與 media-facts.test.ts SQLite 快取）；pnpm test:ui:changed 22/22；獨立安全審查 4 項全修正並重測通過

## 進行中

## 已核定（未做）

## 已登記（未核定）

## 擱置

- **R-605** 資料夾與作品加入最愛功能 ｜中｜一般｜設定｜領域：browse、panel｜依賴：無
  可將任意資料夾或作品加入／取消最愛。細節（存放位置、篩選與入口、視覺展示方式）待後續討論；實作前必須先向使用者確認要如何展示。使用者決定擱置（2026-12-02）

- **R-416** RPG Maker XP/VX/Ace 存檔位置推算：存檔在遊戲根目錄而不是 Save 資料夾 ｜小｜安全邊界｜無｜領域：game｜依賴：無
  從 R-384 拆出。需要真實樣本確認存檔位置與檔名（Save*.rxdata／rvdata／rvdata2）才能做，使用者決定擱置（2026-11-17）

## 發行前關卡

- **R-SIGN 程式碼簽章**（發布正式版 1.0.0 前必做，到時提醒使用者；SignPath Foundation 免費簽章申請未通過，2026-12-15 使用者確認；改用哪種簽章或不簽章尚未決定，發布 1.0.0 前先問使用者）：決定簽章方式後加進 GitHub Actions 發布流程。頁面程序的沙箱例外（C-149）已隨 Electron 移除，WebView2 一直開著沙箱。
- **R-I18N 語系關卡**（每次發行必做）：自動檢查每次提交都跑；發行時只做英日文抽查本版新畫面，見 [執行關卡](architecture/IMPLEMENTATION.md#發行前文案與語系關卡)。母語審閱與授權審閱已於 2026-11-05 完成。

## 已知限制（不是需求）

每條行尾標「（領域：id｜確認：日期）」；該領域程式改動後 `pnpm stale` 會點名重看，首包大小由它和最近一次建置比對。

- 卡片上沒有直接編輯；編輯在資料夾設定，每個欄位各自寫入。（領域：cells、panel｜確認：2026-12-20）
- 窄版遊戲頁工具列（< 620px 篩選改為圖示選單）沒有自動化測試，只用截圖確認過寬版（game-actions-ui 的 620px 只檢查動作編輯器）。（領域：game｜確認：2026-12-19）
- 聲卡實際輸出、滑鼠側鍵實體裝置、其他平台與 Mac 原生啟動不在查收範圍；真實網站登入、遊戲／媒體變體需樣本，未知遊戲保留人工 ROOT／not-game，不重掃或清理真實收藏。（領域：media、detection｜確認：2026-12-20）
- 前端首包約 0.7 MB（主要是 React、Mantine 與核心外殼；五種語系已於 R-584 透過 Vite 虛擬模組改為只載入目前語言）；設定、對話框、搜尋、瀏覽工作區、影片與音樂播放器、版面編輯器、文件檢視器與閱讀器都是用到才載入（R-503、R-665）。（領域：core｜確認：2026-12-21）
- 大型資料夾：5,000 個檔案首頁 96 筆約 0.06 秒，依大小或日期排序約 0.07 秒（Rust 發布版，2026-12-18）；介面一律分批讀，不一次列出全部。依大小或日期排序用列出資料夾時一併得到的值（R-504）：還在寫入、沒關閉的檔案，排序可能照舊的大小，顯示的大小是新的。（領域：files、media｜確認：2026-12-20）

<a id="已交付"></a>
<a id="待實作"></a>
<a id="待查收"></a>
<a id="待查收與限制"></a>
<a id="統一媒體工作區執行順序"></a>
<a id="歷史驗證入口"></a>
