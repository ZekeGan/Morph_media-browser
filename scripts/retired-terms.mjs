// R-683: names of features and technology that no longer exist, so living docs cannot describe them as current.
// Each has what to write instead; `except` marks a sentence that says the thing is gone. Interface wording is
// separate (scripts/text-rules.mjs). Used by scripts/check-static.mjs.
export const retired = [
  { term: '專案分類', use: '「我的群組」或「資料夾類型」；專案沒有分類（C-117）' },
  { term: '每頁筆數', use: '捲到底自動載入下一批（R-600）', except: /沒有每頁筆數/ },
  { term: '旗子圖示', use: '盾牌圖示（R-543）' },
  { term: 'WORKSPACE_REVISION', use: 'SHELL_AND_PROJECTS、BROWSE 或 DETAIL_PANEL（R-682）' },
  { term: 'MEDIA_WORKSPACE', use: 'FILES、DETAIL_PANEL 或 MEDIA_PLAYBACK（R-682）' },
  { term: 'WorkspaceStore', use: '`src-tauri/core/src/library/`（R-664）' },
  { term: 'src/backend', use: '`src-tauri/core/src/`（R-664）' },
  { term: '`rust/', use: '`src-tauri/`（R-685）' },
  { term: 'ipc_shape', use: '`src-tauri/core/src/requests.rs`（R-686）' },
  { term: '側車', use: 'Rust 後端（R-664）', except: /移除 Node 側車/ },
  // Not "Electron" alone: games built with it are detected.
  { term: 'Electron 版', use: 'Tauri 版（R-638）', except: /舊 Electron 版/ },
  { term: 'Node 後端', use: 'Rust 後端（R-664）' },
  { term: 'withoutFlush', use: '直接呼叫；記錄由 Rust 寫（R-695）' },
  { term: 'F11 沉浸', use: '沉浸閱讀用 F（R-710、R-744）' },
  { term: 'F11／T', use: 'F（R-710、R-744）' },
  { term: 'F、T', use: 'F（R-744）' },
  { term: '滾輪翻頁', use: '滾輪縮放，點左右翻頁（R-742）' },
  { term: 'Dagre', use: '左對齊遞迴樹佈局（R-607）' },
  { term: '返回播放佇列', use: '回到大視窗；佇列在各種大小都能打開（R-763）' },
  { term: 'SegmentedControl', use: '`Segments`（R-787）', except: /不直接用 Mantine/ },
  { term: 'iconLabel', use: '`Segments` 的 `show="icon"`（R-787）' },
  { term: '關閉目錄', use: '點內文收起目錄（R-784）', except: /目錄不關閉/ },
  { term: 'search.sqlite', use: '搜尋索引只在記憶體（R-698）' },
  { term: '全域混合佇列', use: '音樂與影片各有自己的播放器與佇列（R-780）' },
]

// Every retired term in a document: [{ line, term, use }], line numbers from 1.
// Link targets are left out: anchors keep the title a decision had at the time.
export function retiredProblems(text) {
  return text
    .replace(/\]\([^)\n]*\)/g, ']')
    .split('\n')
    .flatMap((content, index) =>
      retired
        .filter((rule) => content.toLowerCase().includes(rule.term.toLowerCase()))
        .filter((rule) => !rule.except?.test(content))
        .map((rule) => ({ line: index + 1, term: rule.term, use: rule.use }))
    )
}
