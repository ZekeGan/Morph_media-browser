# CLAUDE.md

M:orph：Windows 優先的資料夾檢視器（Tauri＋Rust 後端＋React＋Vite，pnpm）。使用者最新指示優先；本檔是工作規則的唯一來源（`AGENTS.md` 只是入口）。命令與驗證細節在 [IMPLEMENTATION](docs/architecture/IMPLEMENTATION.md)，發布在 [RELEASING](docs/architecture/RELEASING.md)。

## 授權與分支

- 在 `main` 開發並推送 `origin/main`；不動別人的分支、不強推、不改寫歷史。每批都提交；檢查全過就推送，只有次版號／主版號升級才先問。
- **空檔並行**：使用者提出的新需求不影響手上的功能時，登記後不另等核定，趁等編譯或測試的空檔在自己的分支做（`git worktree add -b r-<編號>-<簡稱> .test-output/r-<編號>`），檢查通過就合併回 `main`、推送並刪掉該分支；會互相影響的排在手上這項之後，大型或會寫入資料的仍先核定。編譯與 UI 測試一次只跑一邊。
- 只有需求有實質歧義、缺必要資料或破壞性操作才停下詢問；保留工作樹內既有未提交變更。使用者說「先討論」時只討論、不改檔案。

## 需求流程

1. **登記**：使用者提出需求時，用 `pnpm item add` 寫進 [需求清單](docs/WORK_ITEMS.md)（格式見該頁），不實作（「空檔並行」除外）；核定後 `pnpm item start`。補齊大小、風險、資料影響、領域、依賴、取代；只有大型或會寫入資料時多回一句預估。
2. **核定**：使用者核定「建議下一批」，即核定該批裡的需求；未核定的不開發（「空檔並行」除外）。一次核定多批時，依下列順序自動接續，不逐批再問。
3. **排序**：先做被依賴的 → 領域重疊的合成一批（程式讀一次、測試跑一次）→ 資料寫入／安全邊界的集中一批（只審一次）→ 小、低風險的先做 → 使用者標「急」的插到最前面 → 會改資料結構的排在相關畫面查收之後。
4. **暫定 → 轉正**：畫面還在變時只做程式＋截圖（`pnpm shot`）＋smoke；新資料欄位在 DATA_FORMAT 標「暫定」。使用者查收畫面通過時同批轉正：補 UI 測試、取消暫定。能放專案或本機設定的就不寫進資料夾記錄；同期多個改結構的需求合併成一次升版。
5. **狀態區塊**：每次回覆結尾附 `pnpm status` 的內容（有改檔或狀態變動時用完整區塊，純問答用 `--short` 的一行），讓使用者不必問「還剩什麼」。

## 起手式（省 Context）

- 讀 `pnpm status`（或 WORK_ITEMS 的相關章節）與 `git status --short`；再從 [docs/README.md](docs/README.md) 的定位表**只取該領域那一列**。平常開發不讀 `README.md` 與 `docs/guides/README.*.md`；要改 README 時只讀目標語系檔與 [README_GUIDE](docs/guides/README_GUIDE.md)。
- 大檔按章節或符號讀（先 `rg` 再 `Read` 指定範圍）；搜尋排除 `-g "!docs/{archive,history,design,decisions}" -g "!.test-output"`。決策只在追溯原因時讀：先看 [DECISIONS](docs/DECISIONS.md) 索引，再開對應月份的一段。

## 修改原則

- 最小必要修改、沿用現有風格；不加未要求的功能或抽象，不順手重構（另登記需求）。修錯先重現並找根因。新寫與改動到的程式遵守 [程式碼可讀性與命名約定](docs/architecture/IMPLEMENTATION.md#程式碼可讀性與命名約定)。
- 規格寫目標，程式是現況，差距進需求清單；規格只寫現行規則，日期與理由寫進決策紀錄，未決選項寫 [OPEN_DECISIONS](docs/OPEN_DECISIONS.md)。新 UI 測試用 `tests/support/app.ts`；單元測試的資料夾、收藏庫與 Explorer 用 `tests/support/workspace.ts`。改函式或介面前先 `rg` 列出會用到它的測試，同批一起改。
- 新增或修改的介面：文字照 [介面文字](docs/specs/UI_TEXT.md#介面文字) 的五條寫，守則分三層（底線必守，其餘是預設、例外寫理由），見 [UI_RULES](docs/specs/UI_RULES.md#三層守則) 與 [視覺規範](docs/specs/UI_STYLE.md)；同批補齊五種語系（`pnpm i18n add <檔案>`）；沿用三主題、圖示、控制尺寸與焦點樣式；純圖示控制預設用 `TipIconButton`（名稱必備，提示的延遲與例外見設計規範第 3 條）。用 `pnpm shot` 看暗色寬窗與寬 900 窄窗；動到版型或樣式再加 `--theme glass`、`--theme paper`。
- **長時間工作不能無聲卡住**：UI 測試一律經執行器（`pnpm test:ui:*`，或 `node scripts/run-ui-tests.mjs <名稱> [--repeat N]` 量偶發失敗，`--verbose` 顯示測試自己的輸出），不直接用 `tsx` 跑 UI 測試；修正時用 `--failed` 只重跑失敗的，全部測試一批只跑一次；跑 UI 測試時不同時編譯、提交或掃描磁碟；執行器會停掉久無進展的測試並印出停在哪裡（STUCK），看它的即時輸出，不接到跑完才顯示的過濾指令；測試裡的等待迴圈都要有期限；其他可能很久的指令加 `timeout`。拆成小步驟、每步完成就回報，先說大概要多久；背景工作超過預估約兩倍（或 10 分鐘）還沒結束，就主動看輸出、回報卡在哪並停掉。驗證新測試在舊程式會失敗用 `pnpm verify:old <測試>`（在另一個 worktree 跑），不在工作目錄換回舊檔。
- 含反斜線或跳脫字元的內容用檔案編輯工具或腳本檔寫入，不用 heredoc 或命令列拼接；格式化工具改到無關檔案時加進 `.prettierignore`。

## 每批收尾（不必詢問，做完再回報）

1. 新增原始檔、測試檔或改規格章節時，同批更新 [docs/areas.json](docs/areas.json) 並跑 `node scripts/areas.mjs readme`。
2. 功能被取代或移除時，同批刪掉對應的程式、測試（含無障礙名稱）、語系文字與規格段落，並把舊名加進 `scripts/retired-terms.mjs`（提交時擋下現行文件再提到它）。
3. 跑 `pnpm stale`，處理它點名的項目；改到的規格卡用 `pnpm item confirm <檔案> --refs R-…` 更新「最後確認」，已知限制用 `pnpm item confirm --limits <領域>`。
4. 先快後慢：型別檢查與相關單元測試全過，才編譯程式並跑 `pnpm test:ui:changed`（只選上次通過之後改到的），一批只編譯一次。**編好就交給使用者試，不打包**：把 `morph.exe` 複製到 `.output/try/` 並附路徑；`pnpm dist` 只在發布前或使用者要安裝檔時跑。全部 UI 測試（`pnpm test:ui:all`）在每完成 2～3 批、合併回 `main` 前與發布前跑；改到資料寫入的批次每次都跑全部。失敗先查 WORK_ITEMS 的已知限制與進行中需求，再分類（產品／測試／環境）再修。
5. CHANGELOG 的 Unreleased 寫一行；`pnpm item review R-… --check "驗收步驟"` 移到「待查收」。
6. 提交、推送，再用 `pnpm clean:test` 清掉測試暫存（實際放在 C:，空間少，不留到下一批）；回報附 30 秒驗收清單、關鍵截圖、`pnpm i18n diff` 列出的新句子與狀態區塊。

- **查收暫停**：待查收超過約 5 項或一個大主題結束時，先停下新功能，跑 `pnpm test:ui:smoke` 與 `pnpm test:ui:all`、檢查三主題與窄窗，再交查收清單。使用者確認後 `pnpm item accept R-…` 刪除那些需求；Unreleased 含新功能時主動建議發布。
- **高風險審查**：資料寫入、身分、清理、遷移，以及安全邊界（IPC、路徑、外部程式、網路）的改動，提交前用獨立代理審查一次（只給該次差異與要查的風險）。
- **版本**：不逐批升版；使用者說要發布才定版（新功能升次版號、純修正升修訂號）。目前是 Beta（0.41.0-beta.1 起）：資料格式變動必須附自動升級；只有使用者確認「這版可以給人用」才打 tag、以 Pre-release 發布。改 `schemaVersion` 須符合 [DATA_FORMAT](docs/architecture/DATA_FORMAT.md#格式升級與相容規則)。
- **換成 Rust 的批次**（C-155）：先用 `pnpm compare:old <腳本>` 讓新舊程式回答同一份問題，差別逐項說明；讀外來檔案的程式另用 `tests/support/damage.ts` 試損壞的檔案。
- 模組責任或資料流改變時，同批更新 `docs/architecture/ARCHITECTURE.md` 的 mermaid 圖。修改本檔流程規則時，檢查 `docs/architecture/WORKFLOW_PROMPT.md` 是否要同步。
- 重大主題結束或對話變長時，先把決策寫進文件，再提示使用者開新對話。

## 不可省略的限制

- 只檢視，不為瀏覽搬移或刪除使用者原始資料夾；不覆蓋或清理他人工作。
- 可攜記錄是資料來源，SQLite 只是可重建索引（[FOLDER_PROJECT_MODEL](docs/architecture/FOLDER_PROJECT_MODEL.md)、[STORAGE_OPTIONS](docs/architecture/STORAGE_OPTIONS.md)）。
- 遊戲 ROOT 內部受保護，導覽不得自動初始化缺失記錄（[GAME_ENGINE_DETECTION](docs/specs/GAME_ENGINE_DETECTION.md)）。
- 掃描與寫入驗證只用受控測試資料；真實收藏只做唯讀檢查（`pnpm detect`），批次寫入或遷移前須有備份與復原路徑。
- 頁面保持在 WebView2 的沙箱裡、沒有 Node，Tauri 權限只限自己的視窗；renderer 不得任意讀路徑或執行命令（[ARCHITECTURE](docs/architecture/ARCHITECTURE.md)）。

## 常用命令

`pnpm dev`／`pnpm build`（含 tsc）／`node scripts/run-unit-tests.mjs <名稱片段>`／`pnpm test`／`pnpm test:ui:changed`（平常用）／`pnpm test:ui:smoke`／`pnpm test:ui:all`（發布前）／`pnpm shot <game|manga|album|other>`／`pnpm detect <資料夾> [--children]`／`pnpm status`／`pnpm stale`／`pnpm item`／`pnpm i18n add`（不帶參數印用法）。提交前的型別、格式、UI 名稱、領域登錄表與文件連結檢查由 `.githooks/pre-commit` 自動執行。依風險選最小有效驗證：[驗證選擇](docs/architecture/IMPLEMENTATION.md#驗證選擇)；回報分清實際執行、未執行與限制。
