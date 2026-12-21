# 需求清單

只放還沒結束的需求；完成並查收的需求刪除（內容在 [CHANGELOG](../CHANGELOG.md) 與 git 歷史）。核定規則由規格持有，按 [任務索引](README.md#按任務定位) 選讀；流程規則在 [CLAUDE.md](../CLAUDE.md)。`pnpm status` 依本頁印出狀態區塊。

**格式**：`- **R-編號** 標題 ｜大小｜風險｜資料影響｜領域：id（見 [areas.json](areas.json)）｜依賴：R-…｜取代：…`，下一行縮排寫補充（可省略）。

- **大小**：小／中／大。
- **風險**：一般／資料寫入／安全邊界（後兩者提交前獨立審查，同批合併審一次）。
- **資料影響**：無／設定（專案或本機設定）／新增欄位（選用，不升格式；畫面查收前標「暫定」）／改結構（升格式，附升級步驟、舊格式樣本與測試，需核定）。
- **狀態**就是所在的章節；編號從 R-201 起，不與歷史 R／T／UI-R 提案混用。

## 待你決定

## 待查收

- **R-671** 外部來源按主機節流排程、限流標頭冷卻期與短期記憶體快取（減少 429/503） ｜中｜安全邊界｜無｜領域：metadata｜依賴：無
  驗收：typecheck/lint/format/check:static 4/4；pnpm test:rust 71/71；pnpm test 501/501；pnpm test:ui:changed 20/20（含 audio-playback-ui、media-feedback-ui、keys-ui、fields-and-sources-ui、musicbrainz-version-ui）；獨立安全審查 6 項全修正並重測通過

- **R-672** 移除 FANZA（DMM Affiliate API）金鑰來源，保留 FANZA 遊戲網址經 VNDB 查詢 ｜小｜安全邊界｜無｜領域：metadata｜依賴：無
  驗收：typecheck/lint/format/check:static 4/4；pnpm test:rust 71/71；pnpm test 501/501；pnpm test:ui:changed 20/20（含 audio-playback-ui、media-feedback-ui、keys-ui、fields-and-sources-ui、musicbrainz-version-ui）；獨立安全審查 6 項全修正並重測通過

- **R-673** MusicBrainz 專輯預覽比對版本封面與專輯代表封面位元組，相同時自動去重只顯示一張 ｜小｜一般｜無｜領域：metadata｜依賴：無
  驗收：typecheck/lint/format/check:static 4/4；pnpm test:rust 71/71；pnpm test 501/501；pnpm test:ui:changed 20/20（含 audio-playback-ui、media-feedback-ui、keys-ui、fields-and-sources-ui、musicbrainz-version-ui）；獨立安全審查 6 項全修正並重測通過

- **R-674** 音樂播放佇列 UI 改版（柔和卡片、播放遮罩、網格保留曲名、清空佇列）與專輯共用封面三層備援 ｜中｜一般｜無｜領域：media｜依賴：無
  驗收：typecheck/lint/format/check:static 4/4；pnpm test:rust 71/71；pnpm test 501/501；pnpm test:ui:changed 20/20（含 audio-playback-ui、media-feedback-ui、keys-ui、fields-and-sources-ui、musicbrainz-version-ui）；獨立安全審查 6 項全修正並重測通過

- **R-617** 將具官方公開搜尋 API 的 URL 來源加入名稱搜尋（MangaDex、Kitsu、MangaUpdates、Google Books、Open Library、小説家になろう、Apple Music、Deezer、SteamGridDB、Wikidata、Wikimedia Commons） ｜中｜安全邊界｜無｜領域：metadata｜依賴：無
  驗收：開啟任一資料夾設定「資料 → 從網站匯入…」，點開來源按鈕確認 20 個搜尋來源依「一般／需要金鑰／成人向」分組且不溢出版面（SteamGridDB 未填金鑰時停用）；依資料夾類型確認精簡預設勾選（一般 4、遊戲 3、書籍 4、音樂 3、影片 2）且勾選新來源（如 MangaDex、Apple Music、Open Library、Wikidata 等）搜尋並點候選可正常進入對應預覽。

- **R-625** 小說閱讀器預讀相鄰章節檔，換檔幾乎不用等 ｜小｜一般｜無｜領域：novel、reader｜依賴：R-634
  驗收：開啟多檔 Markdown 章節小說或小型 TXT（≤512 KB）書架，停在某章約 0.2 秒後由目錄或下一章切到相鄰前後章節應幾乎瞬間顯示（0 次阻塞 IPC，實測 200 段 Markdown 由 53–58 ms 降至 27–33 ms）；離開閱讀器後預讀快取自動清空不留記憶體，大型 TXT（>512 KB）與 EPUB 不會預讀。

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
