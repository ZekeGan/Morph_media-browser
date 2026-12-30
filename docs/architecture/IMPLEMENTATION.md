# 執行與驗證

本頁只維護操作入口與驗證選擇。資料流與邊界見 [ARCHITECTURE](ARCHITECTURE.md)，模組見 [MODULES](MODULES.md)，功能行為見 [任務索引](../README.md)，待辦見 [WORK_ITEMS](../WORK_ITEMS.md)。版本／套件以 package.json 與 lockfile 為準，避免多處抄錄。

## 命令

| 命令 | 用途 |
| --- | --- |
| `pnpm dev` | 開發用視窗：準備授權檔後以 `tauri dev` 開啟，畫面由 Vite 提供並即時更新；改 `src-tauri/` 會自動重編。需要 Rust，第一次要編譯數分鐘。用的是真實的 `%APPDATA%\morph`，安裝版要先關閉 |
| `pnpm build` | `tsc --noEmit` 後把畫面建置到 `src-tauri/dist` |
| `pnpm tauri:build` | `pnpm build`、準備授權檔，再用 `release-fast` 設定編譯出 `src-tauri/target/release-fast/morph.exe`（從頭編譯約 4～10 分鐘，小修改之後約 1～3 分鐘）；UI 測試、截圖與量測都用它 |
| `pnpm tauri:build:release` | 同上，但用發布的 `release` 設定，輸出在 `src-tauri/target/release/`；`pnpm dist` 用它 |
| `pnpm typecheck` | 單獨型別檢查；若本輪已 build 成功，不再重跑 |
| `node scripts/run-unit-tests.mjs <名稱片段>` | 受影響資料測試；加 `--verbose` 顯示全部輸出，其他 `--` 參數交給 Node（如 `--test-name-pattern=`） |
| `pnpm test` | 所有 `tests/*.test.ts`，適用跨模組風險／交付；先編譯 `src-tauri/core` 的小程式，檔案工作由它回答（第一次約 2 分鐘，之後整批約 1 分鐘）。失敗當場印出；某個檔很久沒有進展（平常最長間隔的 3 倍，至少 30 秒；沒有紀錄時 60 秒）就只停掉它，標 STUCK，印出卡在哪個測試與最後在等待的程式位置（R-650，`scripts/test-process.mjs`） |
| `pnpm types:rust` | 改了 `src-tauri/core/src/requests.rs` 的請求型別後，重新產生 `src/shared/requests.ts`；忘了跑時 `pnpm test:rust` 會失敗 |
| `pnpm test:rust` | `src-tauri/core` 的測試（不含視窗外殼）；第一次要編譯約 2 分鐘，之後數秒。會讀寫檔案的測試放在同一個程式 `core/tests/files`，只有會影響整個程式的才另開一個（R-803） |
| `pnpm format`／`pnpm format:check` | Prettier（設定見 prettier.config.cjs）；只涵蓋 src、tests、scripts 的 ts／tsx／mjs，不含 CSS、JSON 與文件。提交前跑 format:check |
| `pnpm lint`／`pnpm lint:fix` | ESLint（設定見 eslint.config.mjs）；檢查單一宣告、多行大括號、重複 import、import 分組排序與區塊空行，涵蓋 src、tests、scripts；src 與 tests 另查忘了等待的 Promise、等待不是 Promise 的值、switch 漏掉的情況（會讀型別；故意不等的寫 `void`）；pre-commit 檢查暫存檔（改到設定檔時跑全站；Prettier 也是，R-702），CI 每次跑全站 |
| `pnpm format:rust`／`pnpm lint:rust` | Rust 的格式（rustfmt，設定見 `src-tauri/rustfmt.toml`；加 `--check` 只檢查，提交到 `.rs` 時自動檢查）與 clippy（警告即失敗；放行的規則在 `src-tauri/Cargo.toml` 的 `[workspace.lints]`，CI 會跑，約 20 秒）。clippy 的建議先確認不改變行為再套用 |
| `pnpm dist`（`--dir` 只產生免安裝資料夾） | 建置並打包到 `.output/release/morph <版本> (<日期> <時間>)/`，照名稱排序最後一個就是最新的（GitHub 上不加日期）：`Morph-Setup-<版本>.exe`（NSIS）、`Morph-Portable-<版本>.zip` 與解開的 `portable/`。約 5 分鐘，需要 Rust，未簽章；設定在 `src-tauri/tauri.conf.json`，安裝程式的附加步驟在 `src-tauri/installer.nsh` |
| `pnpm check:packaged` | 用暫時的資料夾啟動打包後的程式，確認首頁、版本、授權檔與沒有錯誤 |
| `pnpm test:ui:all`／`:smoke`／`:changed` | 跑 `tests/*-ui.ts` 並計時：全部（同時 3 個）、核心 6 項（約 1～2 分鐘）、或上次通過之後改到的部分；行為見 [UI 測試執行器](#ui-測試執行器) |
| `pnpm measure [--runs N] [--only app｜blank]` | 開啟時間與記憶體（R-631），約 10 分鐘，視窗隱形；結果與比較見 [src-tauri/README](../../src-tauri/README.md#開啟時間與記憶體) |
| `pnpm bench` | `tests/support/bench.ts`：比較兩批改動的啟動到首次繪製、開 1,000 個資料夾、捲動幀率、記憶體與打包大小（R-581）；需先 `pnpm tauri:build` |
| `pnpm stress [--fresh] [--build-only]` | `tests/support/stress.ts`：在 `.test-output/stress-env` 建立最壞情況的專案並開啟可見視窗，供手動調校（R-604）；不碰真實收藏與 AppData |
| UI 測試的寫法 | 測試只經 `tests/support/app.ts` 的函式操作外殼（`launchApp`、`resizeApp`、`minimizeApp`、`chooseNext`、`hostCalls`、`stubFetch`、`closeWindow`…）。頁面大小與縮放是模擬的，透明視窗本身不變。視窗 20 秒內沒開好會自動重開，最多三次。WebView2 的設定檔放系統暫存資料夾：專案若在傳統硬碟，連續寫入會塞到視窗開不起來 |
| `node scripts/run-ui-tests.mjs --failed` | 只重跑上次失敗的測試；修正時用這個，全部測試留到一批完成時跑一次 |
| `pnpm shot <類型>` | `tests/support/shot.ts`：以內建範例資料（game／manga／album／other）開專案並截圖，可設 `--width`、`--height`、`--mode`、`--child`、`--settings`、`--out`；輸出於 `.test-output/shot/`，執行完自動清除暫存資料 |
| `pnpm detect <資料夾…> [--children]` | `tests/support/detect.ts`：唯讀執行遊戲引擎偵測並印出引擎與證據；`--children` 逐一檢查子資料夾（一整個遊戲資料夾）。不寫入、不建記錄、不啟動任何程式 |
| `node scripts/run-ui-tests.mjs <名稱> --verbose` | 照常跑，另外顯示測試自己印出的內容（除錯用）。平常的輸出只有建置是否完成、每個測試的結果，失敗時是錯誤訊息、停在測試哪一行、頁面訊息與截圖位置 |
| `node scripts/run-ui-tests.mjs <名稱> --repeat N` | 指定的 UI 測試各跑 N 次、不重試，量偶發失敗；每次都有逾時與視窗清理。要連跑測試一律用這個，不手寫迴圈直接 `tsx` |
| `pnpm item add／approve／start／review／accept／confirm` | 需求清單的例行修改：登記（自動取下一個編號、檢查領域）、移到各節、移到待查收並寫驗收步驟、刪除已查收的；`confirm` 把規格卡或已知限制的「最後確認」改成今天。不帶參數印用法 |
| `pnpm i18n add <檔案.json>` | 一次加入五種語系的介面文字；檢查每種語言都有、`{0}` 佔位符一致，用到禁用詞的句子不收（R-515），已有的句子要加 `--force` 才取代 |
| `pnpm i18n diff [ref]` | 列出相對 ref（預設上次推送的狀態，即這批還沒推送的部分）新增、改翻譯與移除的介面文字，新句子附使用位置；每批收尾貼進回報 |
| `pnpm verify:old <測試> [--ref <提交>]` | 在 `.test-output` 另開 git worktree，用目前的測試跑舊版程式（預設上一次提交），證明新測試抓得到舊錯誤；工作目錄不動，結束後移除 worktree（`node_modules` 以連結共用，先拆連結再刪）。舊版要重新編譯，第一次約 5 分鐘，編好的套件留在 `.output/verify-old`；只能用在 R-638（移除 Electron）之後的提交 |
| `pnpm status`（`--short`） | 依 [需求清單](../WORK_ITEMS.md) 印出每次回覆結尾的狀態區塊 |
| `pnpm stale` | 收尾時點名可能過時的內容：領域登錄表缺漏、程式在「最後確認」之後改過的規格卡、文件提到不存在的檔案、沒有程式使用的語系文字、清單殘留的完成項目、規格裡的「待實作」與過大的規格；只提示不阻擋（`--strict` 才失敗） |
| `pnpm compare:old <腳本.ts> [--ref <提交>]` | 換寫某一塊時用：在舊版（另開 worktree）與目前程式各跑一次同一支腳本，逐項比對它寫出的答案；腳本放暫存資料夾，不進專案，寫法見 `scripts/compare-old.mjs` 開頭（R-653） |
| `node scripts/areas.mjs check／readme／which <檔案>` | 領域登錄表：檢查涵蓋、重產 [README](../README.md) 定位表、查某個檔案屬於哪個領域與該跑哪些 UI 測試 |
| `node scripts/check-visual.mjs` | 視覺數值檢查（R-750）：每個畫面檔寫死的顏色、字級、粗細、圓角、陰影、時間、層級，以及不經共用元件的圖示按鈕與系統確認框，不得多於 `scripts/visual-baseline.json`；`--update` 只會把基準往下調。例外在同一行寫 `/* fixed: 原因 */`。pre-commit 自動執行 |
| `node scripts/check-layers.mjs` | 分層引用檢查：`src/ui/` 不得引用 Node 內建模組，`src/shared/` 不得引用 `src/ui/`、Node、React 或 Mantine；`import type` 不受限。pre-commit 自動執行 |
| `pnpm shot:docs [名稱…]` | `tests/support/docs-shots.ts`：用 `demo-data.ts` 產生的自製示範收藏（封面畫在 `demo-covers.ts`、虛構標題）重拍文件截圖，寫入 `docs/images/`；名稱 `web` 只拍網站用的五張（`web-*.png`，匯入畫面的網站回應是假資料，不連網）；名稱 `store` 用真實畫面排出 itch.io 的 banner 與封面縮圖（`store-pictures.ts`，各類型的卡片版面在 `demo-layouts.ts`），寫入 `docs/brand/store/`；PATH 要有 `ffmpeg`；需先 `pnpm tauri:build`，示範資料建在磁碟根目錄的 `Morph-Demo` 並於結束時刪除 |

記憶體少的電腦（編譯到記憶體不足或整台卡住）讓 cargo 少開幾個工作：同一個終端機先設環境變數 `CARGO_BUILD_JOBS=3`（PowerShell：`$env:CARGO_BUILD_JOBS = 3`），再跑會編譯 Rust 的指令（`pnpm dev`、`tauri:build`、`dist`、`test`、`test:rust`、`lint:rust`、`test:ui:*`）。

## UI 測試執行器

`scripts/run-ui-tests.mjs`（`pnpm test:ui:*` 都經過它）：

- **範圍**：預設同時跑 2 個（`--jobs N` 或 `UI_TEST_JOBS` 可改，`test:ui:all` 是 3；只跑一個或 `--repeat` 時逐一跑）。`--changed` 依上次通過之後的改動檔對應測試（R-652；通過的狀態記在本機的 git ref `refs/morph/ui-passed`，有失敗時要等失敗的都重跑通過才算；沒有紀錄時對比 origin/main），印出距離上次全部測試幾個提交；對應表沒涵蓋的原始檔會列出並改跑 smoke；測試共用的程式與建置設定（`tests/support/`、`tauri.conf.json`、`build.rs`、`Cargo.toml`、`capabilities/`、`vite.config.ts`）改到時也跑 smoke。平常最久的測試先跑。也可加檔名片段，如 `pnpm test:ui:all video`。對應來自 [領域登錄表](../areas.json)。
- **建置與暖身**：`morph.exe` 缺少或比原始檔與建置設定舊時，先跑 `pnpm tauri:build`（2～5 分鐘）。測試開始前先開一次程式，等開始畫面列出專案再關掉（`tests/support/warm-up.ts`，R-654：建置後第一次啟動從冷的磁碟讀程式，會讓最先跑的測試等過 15 秒），失敗只提示、照常跑測試。`--as-built` 測上次編好的程式，不因原始檔較新而重編，也不記為通過（一邊改下一批時用）。
- **失敗與卡住**：失敗的自動重跑一次，第二次才過的標為 FLAKY（拖放類測試怕滑鼠干擾，跑測試時請勿操作滑鼠）；重跑仍失敗才非零結束。很久沒有進展（平常最長間隔的 3 倍，至少 60 秒；沒有紀錄時 4 分鐘；`UI_TEST_TIMEOUT` 可指定秒數）視為卡住，標 STUCK、印出最後在等待的程式位置並停掉它的視窗，不重跑。
- **視窗**：先停掉上次測試遺留的視窗（只限 WebView2 設定檔在測試暫存資料夾的；安裝版與 `pnpm dev` 不受影響，R-456），開著 dev 也能重編、測試與打包。測試時應用程式視窗預設全透明、可點穿、不取得焦點也不進工作列（要看畫面設 `MEDIA_VIEWER_TEST_VISIBLE=1`）。原生訊息方塊（如「放棄未保存的變更」）不會真的跳出，由測試事先給答案；要驗證提示本身用 `unsavedPrompt`。所有 UI 測試都用 `closeApp` 結束。
- **產物**：全數通過時刪除該次在 `.test-output` 新增的產物（失敗時保留供檢查）；`pnpm clean:test` 清除過期產物並保留 `fixtures`。

## 提交前與 CI

- **提交前**（`.githooks/pre-commit`，`pnpm install` 會啟用）：型別檢查；暫存檔的 Prettier 與 ESLint（改到它們的設定時跑全部）；提交到 `.rs` 時的 rustfmt；`scripts/check-static.mjs`（UI 測試找的按鈕／文字仍存在、語系、分層引用、視覺數值、領域登錄表、文件提到的檔案、沒人用的翻譯、已停用的名稱）；提交到的 Markdown 連結。
- **CI**（`.github/workflows/ci.yml`，Windows，推送 main 與 PR）：`check` 工作跑型別檢查、ESLint、格式、`check-static`、`pnpm test`、rustfmt、clippy 與 `pnpm test:rust`；通過後 `package` 工作打包、啟動打包好的程式並安裝再移除安裝檔，`ui-smoke` 工作跑 UI smoke（失敗不阻擋合併）。

不要臆造 lint／舊 UI script；需新命令先查 package.json。未改依賴且環境可用，不例行安裝或更新套件。

應用內沒有開啟 DevTools 的按鍵；需要時設 `MEDIA_VIEWER_TEST_DATA` 與 `MEDIA_VIEWER_TEST_DEBUG_PORT`，從外部瀏覽器連線（見 [src-tauri/README](../../src-tauri/README.md#測試用環境變數)）。修改後端後須重新啟動應用。

## 文件檢查

`node scripts/check-docs.mjs` 預設只查 CLAUDE、任務索引及 WORK_ITEMS；指定檔案可限定本輪範圍，例如 `node scripts/check-docs.mjs docs/specs/EDITOR_DESIGN.md docs/specs/SEARCH_DESIGN.md`。修改章節／檔名時，加上直接引用它的文件，不預設掃完整歷史。

[檢查器](../../scripts/check-docs.mjs) 無額外依賴，檢查本機 Markdown 連結、章節／HTML anchor，以及索引連結的程式／測試路徑；略過 fenced code、行內程式範例及外站網址。支援一般 inline／reference 連結與 ATX 標題，是本儲存庫慣例的輕量檢查，不解析完整 Markdown、程式符號、語意矛盾或外站有效性。變更來源與主文件的關係沿用 [索引](../README.md#按任務定位)，沒有另一套映射清單。

修改檢查器時跑 `node scripts/check-docs.mjs --self-test`，用系統暫存目錄的受控檔案驗證有效／失效連結、重複標題、舊 anchor、空白路徑與不存在的來源／測試；不啟動應用或讀寫收藏。純文件收尾再檢查相關 diff／空白即可，不執行產品測試。語意候選仍須核對核定需求、相關程式及證據，不能按日期或「未實作」關鍵字自動改規格。

## 驗證選擇

開發前先列本次驗收、完成條件與可能失敗的行為，再選能直接暴露它的檢查；依功能涉及範圍納入錯誤、非同步、離開／背景停止及保存／復原情境。簡單任務不另建計畫或測試框架。以下是依風險選擇，並非每輪累加全做。

| 改動 | 最小有效驗證 | 何時擴大 |
| --- | --- | --- |
| 只改文件／Agent 流程 | 改動範圍、有效本機連結、diff／空白；不啟動應用 | 涉及可執行設定時查其有效性 |
| 文案／低風險樣式 | 目標區域檢視；無畫面則明說未執行 | 尺寸、焦點、可捲動範圍改變才加相關尺寸／互動 |
| 共用型別／純邏輯 | 對應測試＋typecheck，或需要建置時以 build 取代 typecheck | 呼叫契約跨模組才補相關端 |
| 導覽／CELL／窗格互動 | 受影響模式與狀態保存的目標操作；需要打包程式時 build 一次 | 共用選取／歷史／模板改動才補其他模式 |
| 後端／Rust 外殼／媒體網址 | build＋受控路徑；來源／邊界與錯誤處理 | IPC／共用串流變更再加相關媒體 |
| 可攜寫入／身分／覆寫／遷移／清理 | 受控資料樹的成功及失敗／取消／復原路徑，確認原檔及無關資料保留 | 涵蓋專案或資料契約擴大，才跑完整資料回歸 |
| 跨模組／明確發版驗收 | build、完整資料測試、適用的現行 UI runner；發版必完成 [文案／語系關卡](#發行前文案與語系關卡)；完整步驟見 [RELEASING](RELEASING.md#定版步驟只在使用者說要發布時做) | 性能／平台／真實樣本有具體風險才另測 |

不要用只鏡像實作的測試替代行為驗證。儲存安全所需檢查不能因「最小」而刪減，詳見 [STORAGE_OPTIONS](STORAGE_OPTIONS.md)。

同批驗證依以下順序收斂，不為每個小改重跑完整流程：

1. **先確認測試前提**：沿用合法 fixture，核對 schema／識別碼、runner 選項與環境工具。UI 測試區分元素存在、可見與可互動；隱藏媒體元素查播放狀態，不等候可見；操作前確認所在模式／視窗尺寸確實提供該控制。
2. **開發中跑目標檢查，穩定後建置**：同批程式就緒再做必要 build，供依賴產物的 UI runner 共用。查明 build 是否包含型別檢查，不假設 bundler 已檢查型別；缺少時另跑 typecheck。只有後續程式變更影響產物時重建，純測試／文件變更不重建產品。
3. **失敗先分類再重跑**：分清產品錯誤、fixture／選擇器錯誤、環境／權限問題。修正對應原因後只重跑失敗項及新受影響情境；不要用加長等待、連續整套重跑掩蓋根因。涉及共用契約或安全風險仍按上表擴大。
4. **通過後收尾**：沿用本批相同程式版本下已通過的結果；新變更只重驗影響範圍，無法判定時才擴大。結果須分清受控案例、真實樣本與未驗範圍；缺少實際故障樣本不靠增加無關成功案例宣稱解決。

## 發行前文案與語系關卡

每次發行必做，文案契約由 [介面文字](../specs/UI_TEXT.md#文案與語系一致性) 持有。一般開發先局部同步；發行前以版本相對上次發行的完整改動為範圍核對，另補既有未受檢查覆蓋的介面，不只看最後一次 commit。

1. 自動檢查（每次提交都跑）：`appearance.test.ts` 確認每個經過 tr() 的字串有五語系且佔位符一致（遞迴掃 src/ui）；`scripts/check-i18n.mjs` 擋下畫面上不經 tr() 的中文、tr() 裡還沒有翻譯的句子，以及主程序新增、沒有翻譯鍵的訊息（主程序訊息以整句比對翻譯；帶數值的句子用 `src/shared/message.ts` 的 `fmt('…{0}…', 值)` 送出，畫面翻譯整句後再填值，紀錄與測試用 `plainMessage()` 取回繁中原句）；`pnpm stale` 點名沒有程式使用的翻譯。主程序既有缺口列在 `scripts/i18n-baseline.json`，翻譯或移除後用 `--update-baseline` 更新，只能變少。同一支檢查也擋下用到禁用詞（`scripts/text-rules.mjs`，見 [介面文字](../specs/UI_TEXT.md#介面文字)）的新句子；既有的在 `scripts/wording-baseline.json`，改好後用 `--update-wording` 更新，只能變少。文件用詞另由 `scripts/check-static.mjs` 檢查：現行文件提到已停用的功能或技術名稱（`scripts/retired-terms.mjs`，附該改寫成什麼）就擋下；功能移除或改名時把舊名加進那份清單（R-683）。
2. 發行時人工抽查：用英文與日文截本版新增／改動的畫面，看截斷、換行、殘留中文與 Tooltip；資料名稱與使用者內容不得被翻譯。用受控資料，不操作實際收藏。
3. 收尾只在 WORK_ITEMS 保留未解差距與必要證據入口，不另產翻譯報告；缺漏或顯示問題未解時，發行驗收不得標為通過，未測情境明列限制。

## 測試定位與失敗處理

不維護逐檔清單（容易過時）；用下列方式找：

- **改了某個原始檔，要跑哪些 UI 測試**：`pnpm test:ui:changed` 依 [領域登錄表](../areas.json) 挑選，並列出沒有歸入領域的檔案；新增原始檔時同批加進登錄表（pre-commit 會擋）。`node scripts/areas.mjs which <檔案>` 可單查。
- **某個功能有沒有測試**：`rg -l "<按鈕文字或函式名>" tests/`；資料測試是 `tests/*.test.ts`，UI 測試是 `tests/*-ui.ts`，共用的啟動與關閉在 `tests/support/app.ts`，資料 fixture 在 `tests/support/model-fixtures.ts`，受控資料夾、收藏庫與 Explorer 的建立和清理在 `tests/support/workspace.ts`，損壞的檔案由 `tests/support/damage.ts` 產生，網站的回應由 `tests/support/network.ts` 代答（測試不連網）。
- **UI 測試找的按鈕還在不在**：`node scripts/check-ui-names.mjs`（pre-commit 已自動執行）。

需要額外參數或環境的測試：

| 測試 | 參數 |
| --- | --- |
| `video-player-ui` | `--list` 列出群組，`--group controls`／`subtitles`／`appearance` 只跑指定群組；`appearance` 群組寫出 `computed-styles.json`，設 `VIDEO_CSS_REFERENCE` 指向舊的 JSON 可比對樣式重整前後 |
| `audio-playback-ui` | `AUDIO_SAMPLE` 指向經授權的唯讀樣本（只複製副本進測試樹） |
| `workspace-polish-ui` | `POLISH_SCOPE=layout`／`folders` 只跑其中一部分 |
| `gallery-performance-ui` | `GALLERY_BENCH_BASELINE=1` 只量測、略過新能力斷言 |
| `tests/performance.ts` | 性能工作按需執行，不是日常門檻；`POC_PERF_COUNT=10000` 放大實體掃描，結果 JSON 在 `.test-output/` |

資料與 UI 測試只使用自建測試樹及隔離的 userData，勿指向使用者收藏。UI 測試開啟編譯好的 `morph.exe`，資料由 `MEDIA_VIEWER_TEST_DATA` 指定；檢查 runner 的媒體生成條件，勿把缺環境工具誤報為產品失敗。

測試的暫存都在 `.test-output`（測試從 `tests/support/test-base.ts` 取得位置）。執行器開始時會清掉超過 24 小時的殘留，其餘超過 2 GB 時從最舊的刪起（最近 1 小時的不動）；`pnpm clean:test` 全部清空（保留 `fixtures`），每批收尾都跑。專案放在傳統硬碟時，把它換成指向固態硬碟的連結，單元測試從 98～275 秒變成約 45 秒（2026-12-17 實測）。先移走或刪除原本的 `.test-output`，再執行：

```powershell
New-Item -ItemType Directory -Force "$env:USERPROFILE\.cache\morph-test-output"
New-Item -ItemType Junction -Path .test-output -Target "$env:USERPROFILE\.cache\morph-test-output"
```

編譯資料夾 `src-tauri/target` 留在專案裡：搬到固態硬碟，小修改後的編譯沒有變快（傳統硬碟 65 秒，固態硬碟 67～80 秒，從頭編譯 583 秒，2026-12-30 實測，R-829），時間花在處理器。

`tests/support/video-fixture.ts` 供播放器與媒體 UI runner 共用受控 H.264／AAC 影片；首次需要 FFmpeg 產生，後續讀取 `.test-output/fixtures/` 並校驗 SHA-256，再複製至各案媒體樹。產生參數改變會使用新的快取目錄；校驗失敗會中止，不繼續使用損壞素材。共享快取不得作為測試修改對象。播放器的取消倒數／離開後不接續以 renderer 受控時鐘越過期限；自然接續仍保留一次實際 5 秒倒數，正式應用計時未改。

播放器 `appearance` 群組拍攝三主題的一般／窄視窗／全螢幕共九種狀態，並寫出該次輸出目錄的 `computed-styles.json`。樣式重整前可先跑一次留基準；重整後設定 `VIDEO_CSS_REFERENCE` 為該 JSON 的路徑，再執行同一群組，比對關鍵元素的計算樣式及窄視窗操作範圍。基準使用受控資料，不作固定產品數值或跨機器像素保證。

先辨別產品、環境或測試定位器失敗，保留失敗輸出／截圖，縮到相關情境再修正。未改應用來源不重複 build；修測試定位器先重跑失敗路徑。只有剩餘跨區風險或交付門檻才再跑整套。

需要反覆執行的長 UI runner，優先讓相關情境可獨立重跑；受控影音等昂貴素材可共用，但每案可變資料及 userData 仍須隔離。只在本次或後續重跑成本值得時調整測試結構，不為小修改例行重構測試。

非同步測試等待可觀察的完成狀態（metadata、字幕結果、圖片解碼／排版等），避免任意延遲。倒數等時間行為保留代表性的真實時間驗證，其餘案例可用受控時鐘或測試注入縮短等待，不改正式環境行為或降低原驗收要求。

開發時先跑受影響情境，最後按矩陣完成一次適用整合驗證。驗收與必要檢查全部通過即交付；只有新修改、失敗或具體剩餘風險才擴大／重跑，不在完成前臨時加入無關驗收。

## 驗證紀錄的使用

本輪交付只回報實際執行的檢查及限制；沒有跑的明寫「未執行」。以前版本的驗收紀錄（`docs/archive/`、`docs/history/`）是歷史證據，不能當本輪通過。

## 程式碼可讀性與命名約定

本節為本專案程式碼可讀性的統一約定，兼顧人類閱讀與 AI 代理定位／局部編輯；**新寫與本次改動到的段落直接遵守，既有舊程式不順手大改**，整理作業依 [WORK_ITEMS](../WORK_ITEMS.md) 分階段執行。

### 格式與視覺節奏

- **單一宣告**：每個 `const`／`let` 獨立宣告，不用逗號串接多個變數或 React `useState`。
- **控制流大括號**：跨行或巢狀的 `if`／`for`／`while`／`else` 一律加 `{}`；單行 guard clause（如 `if (this.closed) return`）可省略。
- **Import 規範**：所有 `import` 置於檔案最上方、不重複引入同一路徑，依「Node 內建與外部套件 → `src/shared/` → 同層與子模組 → CSS」分組，組間留一行空行。
- **區塊留白**：頂層宣告（import 區塊、型別定義、函式／方法）以及元件內邏輯段落（state、effect、handler、return）之間留一行空行，避免全檔緊貼無留白。

### 命名約定

- **布林值**：優先使用 `is*`、`has*`、`can*`、`should*`（例如 isEditorOpen、hasUnsavedChanges），避免裸名詞（如 `editor`、`problems`）與物件或視窗混用。
- **識別碼與草稿**：ID 帶 `*Id` 後綴（例如 selectedProjectId）；編輯中未保存的副本帶 `*Draft`（例如 projectSettingsDraft），避免與視窗開關（例如 isAppSettingsOpen）撞名。
- **函式與方法**：用動賓片語表明動作（例如 readCheckedRecord、updateFolderDetails、requestLibrary、requestExplorer），避免過短或名詞化（如 `act`、`run`、`record`、`details`）。
- **驗證與型別守衛**：統一以 `is*`／`isValid*` 開頭（如 `isFolderKind`、isPlainObject、isValidAsset）。
- **參數名稱**：跨多行函式、驗證器與複雜 callback 避免單字母參數（`v`、`a`、`f`、`r`、`p`），改用有語意的名詞（`value`、`asset`、`field`、`row`、`project`）。
- **新檔檔名**：React 元件用 `PascalCase.tsx`、custom hook 用 `use*.ts`（如 `useCardSettings.ts`）、`src/shared/` 的新建純 TypeScript 模組統一用 `kebab-case.ts`；既有舊檔不為風格單獨搬移。

### 結構與單檔規模

- **檔案頭責任摘要**：主要模組頂部留 2～3 行註解，說明本檔負責什麼、不管什麼與關鍵不變量；保留解釋「為什麼」與 `R-xxx` 脈絡的註解。
- **優先 Early Return**：多條件驗證（如資料模型檢查）與啟動流程採條列式 `if (!...) return false` 或分段輔助函式，減少深層巢狀、巨型 `&&` 鏈與多層三元運算。
- **抽具名型別與收斂狀態**：React 元件超過約 4 個 props 時抽出頂部具名 `interface <Name>Props`；成對連動的多個 `useState` 收斂為單一狀態物件或 custom hook。Class／模組頂部複雜的 `Map` 或快取結構抽出具名 `interface`，標明 `private`／`readonly` 並分區。
- **合理模組粒度**：新檔目標約 200～500 行；超過約 800 行且持續演進的熱點檔，應按責任拆出純邏輯、子 hook 或分派模組，同時避免切得過碎成數十行的小檔。
