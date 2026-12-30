# 找作品：用名稱搜尋與貼網址

> 最後確認：2026-12-30（R-831）。「從網站匯入…」怎麼找到要匯入的那一筆；各網站的讀取方式、金鑰、預覽與套用見 [外部資料預覽與匯入](METADATA_ENRICHMENT.md)。

## 用名稱搜尋

（R-418、R-617、R-671、R-672）

### 問哪些網站

資料夾設定的「從網站匯入…」上方有搜尋框，預設填入資料夾名稱（可改，上限 200 字）。按搜尋後 main 同時向勾選的來源（共 19 個具公開搜尋 API 的來源：VNDB `kana/vn`、MusicBrainz `release-group`、AniList GraphQL（含成人作品並依 `isAdult` 標示）、Bangumi `v0/search/subjects`（有 Bangumi 個人權杖才含 NSFW 並依 `nsfw` 標示，沒有就排除）、Steam 商店搜尋 `api/storesearch`（`l`、`cc` 跟第一個偏好語言）、DLsite `product.json?keyword=`（無排名、約取最新 50 筆符合者，標題含關鍵字的排前面；店別須是 DLsite 轉接器接受的店，`age_category` 3 標示成人）、nhentai `api/v2/search`（全部標示成人）、MangaDex `/manga?title=`（含所有分級，依偏好語言取標題、`erotica`／`pornographic` 標示成人）、Kitsu `anime`＋`manga`（交錯合併並依 `nsfw` 標示成人）、MangaUpdates `v1/series/search`（`series_id` 轉 base36 組網址，含 `Adult`／`Hentai` 類型標示成人）、Google Books `books/v1/volumes`（有金鑰時自動帶 `key`、`MATURE` 標示成人）、Open Library `search.json`、小説家になろう `novelapi`＋`novel18api`（R18 交錯合併並標示成人）、Apple Music `itunes.apple.com/search`（`country`、`lang` 跟第一個偏好語言）、Deezer `search/album`（錯誤碼 4 視為來源忙碌）、Wikidata `wbsearchentities`（語系跟第一個偏好語言）、Wikimedia Commons `list=search`（限命名空間 `File:`，以 `curid` 組網址））各要最多 10 筆，每家 15 秒逾時、一家失敗只在候選上方提示「○○ 搜尋失敗」（附原因與「再試一次」按鈕，且全部勾選來源皆失敗時不誤顯示「沒有找到結果」，R-570）。

### 限流、重試與快取

連線層依主機節流排程（`musicbrainz.org` 1500 ms 且單次預算 45 秒、`coverartarchive.org` 500 ms，`itunes.apple.com`／`nhentai.net`／`api.syosetu.com` 1100 ms，`api.mangadex.org`／`openlibrary.org`／`api.deezer.com`／`graphql.anilist.co`／`api.vndb.org` 300 ms；以受請求期限約束的 `Condvar` 鎖定避免超時排隊阻塞）；來源回 429 或 503 時於預算期限內最多退避重試 3 次（含抖動）；MusicBrainz 過載時不分對象隨機拒絕多數請求，所以重試到 45 秒預算用完為止（先等 2.5 秒，之後每次 3.5 秒，約 10 次；它給的 `Retry-After` 一律是 1 秒，R-831；不需要的回應內容（忙碌、失敗、封面轉址）仍讀完，讓下一次沿用同一條連線，因為它建立新連線常要 10～20 秒，R-828），優先解析 `Retry-After`／`X-RateLimit-Retry-After`／`X-RateLimit-Reset` 標頭，若等待時間超過剩餘預算或上限則立即記錄該主機冷卻期（最長 60 秒）並快失敗回報剩餘秒數（「請等約 X 秒後再試」）；搜尋結果（30 分鐘、上限 128 筆）與預覽結果（30 分鐘、上限 32 筆／32 MiB，含 SHA-256 金鑰指紋隔離；`testKey` 繞過快取，`metadataApply` 後清除預覽快取）採短期有界記憶體快取避免重複操作觸發限流（R-671、R-677）；封面下載亦經 `net::ask` 支援暫時性 429／503／斷線重試；GET 請求遇閒置連線重置（非逾時）或暫時性 502／504 亦於短暫等待後自動重試一次（R-570）。

### 候選清單

畫面對每個來源各送一個搜尋請求，先回答的先列出，晚到的接在清單後面；等超過 3 秒時在清單下方寫出還在等哪些來源，MusicBrainz 另說明最久約 45 秒（與單次預算相同）。失敗的來源也寫在清單下方，不推動清單（R-828）。

候選顯示標題（依偏好語言）、年份或藝人與來源；位址由檢查過的 ID 組成，選一個就等於貼上它的網址並走一般預覽，不自動配對。成人向來源列入搜尋（C-143），已知是成人的候選在清單上標「成人」（`MetadataCandidate.adult`）；VNDB 沒有便宜的作品成人旗標，不標示。使用者設定了 TMDB 金鑰時多問 TMDB（`search/multi`，只收電影與影集，`language` 依第一個偏好語言，金鑰與來源轉接器一樣只在 main 讀取），設定了 SteamGridDB 金鑰時多問 SteamGridDB（`api/v2/search/autocomplete`，Bearer 權杖，阻擋 `.`／`..` 路徑段正規化）；沒有金鑰就不問也不提示失敗（R-419、R-617）。不含需登入或無公開 JSON API 的來源（ExHentai、Pixiv、Hitomi.la、BOOTH、カクヨム、itch.io、Danbooru、E-Hentai）。

### 選擇來源

搜尋框右邊、「搜尋」按鈕左邊的來源按鈕決定要問哪些來源（R-424；R-443 改成按鈕：寫出第一個來源名稱再「+N」，滑過列出全部，沒選時紅字「未選來源」且不能搜尋；點開分組勾選「一般」「需要金鑰」「成人向」，下方有「設定金鑰」與「還原此類型預設」）：請求 `metadataSearch` 可帶 `sources`（已知搜尋來源 ID 的清單，最多 19 個，IPC 檢查；未知 ID 整個請求被拒）；`searchSources` 只問清單內的來源，沒帶就問全部，清單是空的就丟錯（不當成全部，避免呼叫端的疏忽變成全搜）。沒金鑰的 TMDB 與 SteamGridDB 即使被選也照舊略過；畫面上它們顯示為停用並標「需要金鑰」，選單裡附前往金鑰設定的按鈕。勾選依資料夾類型記在本機工作區偏好 `searchSources`（`{ game?, book?, music?, video?, general? }`，每個值是來源 ID 清單，不寫進專案或資料夾記錄、不隨設定包匯出；讀取舊設定檔／還原點／設定包時自動剔除已移除的 `fanza`，R-672）；某類型從沒選過時用精簡預設勾選（2–4 個主力來源）：遊戲 VNDB、Steam、DLsite；書籍 AniList、Bangumi、nhentai、DLsite；音樂 MusicBrainz、Apple Music、Deezer；影片 TMDB、AniList；一般 VNDB、MusicBrainz、AniList、Bangumi；其餘來源於選單供使用者自選，改過就記住該類型的選擇。成人向來源可以取消勾選。遊戲設定的「存檔資料夾」下，若資料夾記錄有匯入的引擎欄位（如 VNDB 的 ENGINE），並列「來源：○○｜本機：○○」，名稱在忽略大小寫、空白與標點後不同時加一句提示（R-418）。請求 `metadataSearch` 不經資料庫鎖，只問網站（`src-tauri/core/src/sources/search.rs`）。

## 只貼網址

資料夾設定的「資料」分頁上方的「從網站匯入…」不再先選來源；由網址網域自動辨識（純數字視為 Steam App ID），辨識成功時輸入框右側顯示站名（商店網址顯示「經 VNDB」），才可按「取得預覽」；未知網址就地顯示錯誤。說明提示只有一句與範例，支援的網站依種類列在可展開的「支援的網站」裡（R-329）。不依分類限制來源。
