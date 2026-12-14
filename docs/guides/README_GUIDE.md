# README 編寫與去 AI 味審查規範

> **按需讀取**：平常開發程式、改規格或修 bug **不要讀本檔，也不要讀根目錄 `README.md` 或 `docs/guides/README.*.md`**。只有任務明確要改 README 時，才只讀「目標語系 README ＋ 本檔」。

## 1. 檔案位置與 Token 最小讀取規則

- **根目錄只留英文 `README.md`**，其餘語系全部收在 `docs/guides/`（`docs/guides/README.zh-TW.md`、`docs/guides/README.zh-CN.md`、`docs/guides/README.ja.md`）。

修改 README 時，只讀取必要檔案，不要順手把全專案規格或全部語系都載入：

1. **必讀**：本次要改的那一份 README（`README.md` 或 `docs/guides/README.<語系>.md`）＋ 本檔。
2. **按需查證**：若需確認版本號只讀 `package.json` 前 10 行；若需確認功能現況只查對應單一文件（如 `docs/guides/USER_GUIDE.zh-TW.md` 或 `CHANGELOG.md` 最新一段）。
3. **不要讀**：其他未要求修改的語系 README、`docs/WORK_ITEMS.md`、`docs/specs/` 全文、原始碼。

## 2. 結構與篇幅基準

目標讀者是**第一次點進 GitHub 的一般使用者**（不是要來改程式的開發者）。總篇幅控制在 **80–110 行**。

固定順序：

1. **頂部**：只放置中的 `<picture>` 明暗雙色 Logo（`width="96"`，`alt="M:orph"`，不另加專案名稱標題文字）＋ 置中語系切換列 ＋ 1 句白話標語 ＋ 1 段簡短定位（首屏不放超大圖，直接進功能與示範）。
2. **功能**：4–5 條短句，講使用者實際能做什麼，不塞完整清單或規格細節。
3. **操作示範**：1–2 段短 GIF（未錄製前先用佔位 GIF，檔名固定在 `docs/images/demo-*.gif`，錄完直接覆蓋即可），每段配清楚小標題與一行 `動作 A → 動作 B → 結果`。
4. **畫面一覽**：只放同類、對齊的靜態截圖橫排展示（例如瀏覽模式與不同主題），不要把獨立功能頁硬塞進無關截圖表裡。
5. **開始使用**：下載方式 ＋ 3 步上手 ＋ 導流到對應語系的 `USER_GUIDE`。
6. **三個承諾**：獨立成節，講清楚檔案安全、遊戲保護、本機／隱私邊界。
7. **支援範圍**：支援的平台、媒體與來源，以及明確的不支援／限制。
8. **授權**：先列授權名稱與著作權，再用 3 行 `✅`／`❌` 講白話重點（含商標限制）。
9. **程式碼簽章政策**：**必須保留 SignPath 規範要求之文字與結構**（見第 4 節）。
10. **回報問題**：列出需要附的資訊、提醒遮蔽私人路徑與勿傳未授權檔案，安全漏洞導向 `SECURITY.md`。
11. **專案狀態與底欄**：版本、Beta 風險提醒、人主導／AI 開發說明，最後一行收斂連結（更新紀錄 · 使用指南 · 貢獻方式 · 開發文件）。

- **開發者內容（Build from Source、常用指令、目錄地圖）不放 README**，由底欄導向 `CONTRIBUTING.md`、`docs/guides/OVERVIEW.md` 或 `docs/README.md`。
- 詳細操作流程、資料夾存放路徑、疑難排解留在 `docs/guides/USER_GUIDE*.md`，不在 README 重寫。

## 3. 去 AI 味寫作規則

寫法目標：**像作者本人在跟朋友介紹自己做的工具**——直白、具體、克制、有取捨。

### 禁用清單（看到就改）

- **行銷／空泛修飾詞**：一站式、無縫、全面賦能、極致體驗、輕鬆搞定、打造專屬、自由掌控、深度整合、強力支援、智慧匯入、優雅地、流暢體驗、告別繁瑣、不再需要……。
- **AI 定番句型**：
  - 排比口號（例如「直接看、直接播、直接開」或連續三個四字對仗標題）。
  - 轉折套話（「不只是 A，更是 B」「不是 A，而是 B」「無論是……還是……都能……」）。
  - 破折號 `——` 或全形分號 `；` 反覆用來硬接兩段句子（除合規條款外，優先用句號拆短句）。
  - 翻譯腔連接詞（此外、與此同時、值得一提的是、透過……從而……、為您帶來……）。
  - 過度工整的「**四字標籤**：兩行功能大雜燴」格式。
- **過度承諾**：不要寫「完全安全」「隨時還原」「免備份」「永不遺失」「零風險」；改寫成具體行為與前提（例如「不搬移也不改名原始檔案」「測試版使用前建議先留備份」）。

### 建議寫法

- 用短句與具體動詞：「點開就能看」「資料存在資料夾裡的 `.morph`」「只在你按搜尋時才連線」。
- 該承認的限制直接寫出來（未簽章、只打包 Windows、部分影片編碼播不了），誠實比漂亮話更自然。
- 繁體中文使用台灣日常慣用語（資料夾、檔案、預設、剪貼簿、點兩下），不用大陸或直譯腔。

## 4. 不可更動的合規條款（SignPath）

修改或翻譯 README 時，`程式碼簽章政策`／`Code Signing Policy` 必須完整保留：

- `Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).` 原句不可刪改。
- 簽章範圍（僅限本儲存庫 Releases 且由 GitHub Actions 建置）、團隊角色（Committers / Reviewers / Approvers 皆為 Zeke Gan）、以及隱私政策英文原句 `This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it.` 不可刪改。

## 5. 強制審查機制（改完 README 必跑）

每次新增或改寫 README，完成前必須通過兩道檢查，缺一不可：

### 第一道：靜態連結與引用檢查

```bash
node scripts/check-docs.mjs <改動的README路徑>
pnpm check:static
```

### 第二道：獨立去 AI 味審查（隔離視角）

寫稿的代理**不可自己宣稱沒 AI 味**。必須另開一個獨立子代理（只傳入「修改後的 README 全文」與本檔第 2–4 節，不附寫作討論紀錄），請它以「對 AI 生成文案非常敏感的真實 GitHub 讀者」立場逐段檢查：

1. **AI 腔偵測**：點出所有聽起來像 AI 寫的詞、句型、節奏或過度整齊的段落，並給出具體改寫。
2. **過度承諾與膨脹**：檢查有沒有誇大效果、沒說清前提，或塞了不屬於首頁的開發細節。
3. **事實與合規**：確認 SignPath 必需原句、版本號、圖片與連結皆正確無誤。
4. **明確判定**：只能輸出 `PASS` 或 `REVISE`。只要結果為 `REVISE`，就必須依意見修稿並重跑審查，直到取得 `PASS`。
