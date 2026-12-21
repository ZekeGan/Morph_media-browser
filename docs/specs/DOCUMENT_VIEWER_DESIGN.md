# ZIP／CBZ 與 PDF 唯讀觀看

> 最後確認：2026-12-20（R-664）。ZIP／CBZ、RAR／7z、PDF 與 Markdown 檢視的現行規則；TXT／EPUB 文字書由同一個入口轉給 [小說閱讀器](NOVEL_READER.md)。程式：`src/ui/documents/DocumentViewer.tsx`、`src/ui/documents/MarkdownDocument.tsx`、`src-tauri/core/src/zip.rs`、`src-tauri/core/src/foreign.rs`、`src-tauri/core/src/explorer_dispatch/mod.rs`。

入口為資料夾內容的書架（每本一列，附閱讀進度與「開始閱讀／繼續閱讀」，R-338），或中央「檔案」總覽選取後檔案頁的主要按鈕（R-337）。不修改原始文件、不解壓到媒體目錄、不為壓縮檔內部建立可攜記錄。

## ZIP／CBZ

`src-tauri/core/src/zip.rs`（R-640，由 `src-tauri/core/src/explorer_dispatch/mod.rs` 呼叫）以隨機存取讀 ZIP central directory，將支援的圖片自然排序後交給既有漫畫閱讀器。頁面透過受控的 `archive/` 媒體網址（由 Rust 媒體伺服器提供）讀取；每次核對原檔路徑、大小、修改時間、local header、檔名、解壓大小、CRC 與影像簽名。只解析資料，不執行壓縮檔或遠端程式碼。

- 支援 store／deflate 及現有圖片解碼種類；內部資料夾作為頁面路徑，不向檔案系統解壓。
- 拒絕加密、不支援壓縮法、分卷、ZIP64、損壞／截斷目錄、重複路徑、符號連結、不安全相對路徑及超限圖片。目錄最多 20,000 項／8 MiB，單張解壓上限 64 MiB，另限制壓縮比例與總宣告大小。具體值以程式碼為準。
- 資料夾裡的 CBZ 讀到最後一頁，依檔名順序接到下一個 CBZ（與文字書相同的「下一本：…再按一次下一頁開啟」，R-415）；最後一本只提示已是最後一頁。
- **RAR／CBR 與 7z／CB7**（R-407、R-620）：由 `src-tauri/core/src/foreign.rs` 以編進程式的 libarchive（`src-tauri/core/libarchive/`，BSD；只編入 RAR、RAR5、7-Zip，只讀）讀取（R-640）。libarchive 是 C 程式、檔案不可信，所以在另一個 `morph.exe` 程序裡執行：讀完檔案後降到 Windows 最低完整性等級，不能寫檔、開其他程式或用超過 2 GiB 記憶體；當掉或關掉只影響那個壓縮檔，它回報的名稱、大小與圖片在外殼這側再檢查一次。格式以檔案開頭位元組判斷，不看副檔名（所以內容其實是 ZIP 的 .cbr 照 ZIP 讀）。檔案先整個複製進該程序的記憶體（上限 512 MiB，一次只留一個），列目錄後每次只在記憶體中解開一張圖給閱讀器，不寫到磁碟、不碰媒體資料夾；路徑規則、單張 64 MiB、總宣告大小 2 GiB、項目 20,000 與 ZIP 相同，另拒絕加密的圖片項目，符號連結、資料夾與加密的非圖片項目略過不列，名稱以 `-`、`@` 開頭或含 `:` 者視為不安全；中日文等非 ASCII 檔名以 UTF-8 讀出。目錄損壞或截斷時拒絕開啟。解壓與校驗（大小、libarchive 解碼時的 CRC、影像簽名）在獨立低權限子程序進行、不阻塞主視窗；RAR 未壓縮（stored）的項目 libarchive 不驗 CRC，只靠大小與影像簽名，實心（solid）大檔每張圖要解開前面的區塊，會較慢；暫不支援密碼與分卷。
- 資料夾裡的漫畫壓縮檔（CBZ、CBR、CB7）沿用資料夾的閱讀設定，並各自記住讀到的頁（`volumes`），再開時從該頁繼續。
- 壓縮檔變更需重新開啟，失敗顯示錯誤並保留原檔。更多檔名編碼另排。

## Markdown

Markdown 筆記（`.md`，R-622）以文件方式顯示（`src/ui/documents/MarkdownDocument.tsx`），不是書：

- 固定橫排、跟介面一致的主題與字型，內文限一欄寬（約 48em）置中；不套小說閱讀器的直排、字型、紙張底色等設定，不顯示章節、部分或閱讀進度，也不記讀到哪裡。
- 嵌在媒體檢視器裡時沒有自己的標題列，只用外層那一條（檔名、佇列、關閉）；單獨開啟時有檔名與「關閉」。Esc 關閉；焦點在搜尋框且有字時先清空。
- 工具列：「Markdown 排版」切換排版／原始文字；搜尋框（Ctrl+F）標出所有符合處，顯示「第幾個／共幾個」，Enter／Shift+Enter 或「上一個結果／下一個結果」按鈕切換並捲到該處。標示用 CSS highlight，不改寫排好的內容。
- 排版與安全規則同 [NOVEL_READER](NOVEL_READER.md)：不執行 HTML、不載圖片、只有 http／https 連結可點。

## PDF

PDF／ZIP 在全視窗的媒體檢視器開啟，旁邊是同資料夾的檔案佇列（`MediaViewer`），依 [大視窗與媒體清單](MEDIA_PLAYBACK.md#大視窗與媒體清單)；外側文件清單與 PDF／ZIP 內部頁序分開。下列原生 viewer／唯讀／授權限制照舊。

`DocumentViewer` 使用 WebView2 內建的 PDF viewer，沿用受控 Range 串流，提供原生頁碼、縮圖及縮放。PDF 的頁框只能開自己的媒體網址，讀不到後端的 token；沒有新文件解碼依賴。文件 JavaScript 由原生 PDF viewer 封鎖。

焦點限制在檢視區，外層關閉／Esc 回到入口；離開卸載 iframe，不自動保存或改寫原 PDF。原生 PDF 工具列及其介面語言由 Chromium 提供，不是應用程式的可攜設定；PDF 內原文保持原樣。加密、表單、特殊字型與大型真實文件仍需樣本查收。

## 驗證

`tests/archive-foreign.test.ts`：RAR（手寫 stored 檔）與 7z（`tests/fixtures/pages.7z`，LZMA2 壓縮、含中文檔名）的列目錄、逐張解壓、依內容判斷格式、校驗失敗、截斷、檔案變更與不安全名稱；`tests/book-volumes-ui.ts`：列表順序、共用設定、每卷進度與 CBR。

`tests/decided-media.test.ts`：受控 store／deflate、CRC、惡意路徑、重複／加密／超限／損壞與原檔不變。

`tests/decided-ui.ts`：實際 ZIP／CBZ 圖片解碼、原生 PDF 頁面與 viewer 載入、關閉與原檔比對。只驗受控資料，不將圖片副檔名或 iframe 存在當作已成功解碼。
