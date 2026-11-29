import { GROW_KINDS } from '../../shared/cardGrid'
import { isFieldKind } from '../../shared/explorer'
import type { Cell, CellKind } from '../../shared/model'

import type { IconName } from '../common/icons'
import { t as tr } from '../i18n'

export type OverflowMode = 'truncate' | 'wrap' | 'grow' | 'scroll'
export type SystemInfoKey = NonNullable<Cell['systemInfo']>

export interface CellCapability {
  label: string
  hint: string
  icon: IconName
  hasContent: boolean
  hasTextStyle: boolean
  overflowModes: OverflowMode[]
  copyable: boolean
  cardOnly: boolean
  isButton: boolean
}

const textSpec = (
  label: string,
  hint: string,
  icon: IconName,
  more: Partial<CellCapability> = {}
): CellCapability => ({
  label,
  hint,
  icon,
  hasContent: false,
  hasTextStyle: true,
  overflowModes: [],
  copyable: false,
  cardOnly: false,
  isButton: false,
  ...more,
})

const overflowFor = (kind: CellKind): OverflowMode[] => {
  const modes: OverflowMode[] = ['truncate']
  if (['name', 'path', 'field-text'].includes(kind)) modes.push('wrap')
  if (GROW_KINDS.includes(kind)) modes.push('grow')
  if (['field-text', 'field-tags', 'static-text'].includes(kind)) modes.push('scroll')
  return modes.length > 1 ? modes : []
}

// R-575: single registry of CellKind labels, hints, icons and inspector/palette capabilities.
export function cellRegistry(): Record<CellKind, CellCapability> {
  const field = (
    kind: CellKind,
    label: string,
    hint: string,
    more: Partial<CellCapability> = {}
  ): CellCapability =>
    textSpec(label, hint, 'grid', {
      hasContent: true,
      overflowModes: overflowFor(kind),
      ...more,
    })

  return {
    name: textSpec(tr('資料夾名稱'), tr('顯示資料夾名稱'), 'folder', {
      overflowModes: overflowFor('name'),
    }),
    path: textSpec(tr('目前路徑'), tr('顯示資料夾的完整路徑'), 'folder-go', {
      overflowModes: overflowFor('path'),
    }),
    'field-text': field('field-text', tr('文字欄位'), tr('顯示一個文字欄位的值'), {
      copyable: true,
    }),
    'field-tags': field('field-tags', tr('標籤'), tr('顯示一個標籤欄位的值'), { copyable: true }),
    'field-number': field('field-number', tr('數字'), tr('顯示一個數字欄位，可呈現為評分或進度')),
    'field-date': field('field-date', tr('日期時間'), tr('顯示一個日期時間欄位的值')),
    'field-boolean': field('field-boolean', tr('是／否'), tr('顯示一個是／否欄位的值')),
    'field-enum': field('field-enum', tr('單選'), tr('顯示一個單選欄位的值')),
    'field-url': field('field-url', tr('網址'), tr('顯示一個網址欄位，可自訂連結文字'), {
      copyable: true,
    }),
    'field-date-only': field('field-date-only', tr('日期'), tr('顯示一個日期欄位的值')),
    'static-text': textSpec(tr('版面文字'), tr('固定的文字，每張卡片都一樣'), 'edit', {
      hasContent: true,
      overflowModes: overflowFor('static-text'),
    }),
    spacer: textSpec(tr('空白間距'), tr('空白位置，用來撐開版面'), 'maximize', {
      hasTextStyle: false,
    }),
    'system-info': textSpec(tr('系統資訊'), tr('顯示分類、檔案數或容量'), 'sliders', {
      hasContent: true,
    }),
    image: textSpec(tr('圖片'), tr('可為每個資料夾各自選圖，也可留空'), 'image', {
      hasContent: true,
      hasTextStyle: false,
    }),
    divider: textSpec(tr('分隔線'), tr('分隔線'), 'minus', { hasTextStyle: false }),
    'open-folder': textSpec(tr('開啟資料夾'), tr('一鍵開啟這個資料夾'), 'external', {
      hasContent: true,
      isButton: true,
      cardOnly: true,
    }),
    'game-launch': textSpec(tr('啟動遊戲'), tr('啟動遊戲（用這個遊戲設定的啟動檔）'), 'play', {
      hasContent: true,
      isButton: true,
      cardOnly: true,
    }),
    'game-extra': textSpec(
      tr('遊戲附加按鈕'),
      tr('開啟存檔資料夾、用 Steam 啟動或在商店開啟；不能用時變灰並說明原因'),
      'external',
      { hasContent: true, isButton: true, cardOnly: true }
    ),
    'album-play': textSpec(tr('全部播放'), tr('卡片：依專輯曲序播放全部音檔'), 'play', {
      hasContent: true,
      isButton: true,
      cardOnly: true,
    }),
    'album-shuffle': textSpec(tr('隨機播放'), tr('卡片：隨機順序播放專輯音檔'), 'shuffle', {
      hasContent: true,
      isButton: true,
      cardOnly: true,
    }),
    'video-play': textSpec(tr('播放影片'), tr('卡片：播放影片，影片中斷過時改為繼續觀看'), 'play', {
      hasContent: true,
      isButton: true,
      cardOnly: true,
    }),
    'book-continue': textSpec(tr('繼續閱讀'), tr('卡片：繼續閱讀或開始閱讀'), 'book', {
      hasContent: true,
      isButton: true,
      cardOnly: true,
    }),
  }
}

export function cellCapabilities(kind: CellKind): CellCapability {
  return cellRegistry()[kind]
}

export function cellLabels(): Record<CellKind, string> {
  const reg = cellRegistry()
  return Object.fromEntries(
    (Object.keys(reg) as CellKind[]).map((kind) => [kind, reg[kind].label])
  ) as Record<CellKind, string>
}

export function cellHints(): Record<CellKind, string> {
  const reg = cellRegistry()
  return Object.fromEntries(
    (Object.keys(reg) as CellKind[]).map((kind) => [kind, reg[kind].hint])
  ) as Record<CellKind, string>
}

export function cellHasContent(cell?: Cell): boolean {
  if (!cell) return false
  return isFieldKind(cell.kind) || cellRegistry()[cell.kind].hasContent
}

export interface SystemInfoMeta {
  value: SystemInfoKey
  label: string
  hint: string
  icon: IconName
  group: 'general' | 'game' | 'music' | 'video' | 'book'
}

// R-575: single source for all 18 system-info entries (palette presets + grouped inspector select).
export function systemInfoEntries(): SystemInfoMeta[] {
  return [
    {
      value: 'category',
      label: tr('分類'),
      hint: tr('顯示分類、檔案數或容量'),
      icon: 'sliders',
      group: 'general',
    },
    {
      value: 'files',
      label: tr('檔案數'),
      hint: tr('顯示分類、檔案數或容量'),
      icon: 'sliders',
      group: 'general',
    },
    {
      value: 'size',
      label: tr('容量'),
      hint: tr('顯示分類、檔案數或容量'),
      icon: 'sliders',
      group: 'general',
    },
    {
      value: 'playTime',
      label: tr('遊玩時間'),
      hint: tr('從 M:orph 啟動的累計遊玩時間'),
      icon: 'sliders',
      group: 'game',
    },
    {
      value: 'lastPlayed',
      label: tr('最後遊玩'),
      hint: tr('最後一次從 M:orph 啟動的時間'),
      icon: 'sliders',
      group: 'game',
    },
    {
      value: 'engine',
      label: tr('遊戲引擎'),
      hint: tr('掃描時偵測到的遊戲引擎'),
      icon: 'game',
      group: 'game',
    },
    {
      value: 'albumName',
      label: tr('專輯名稱'),
      hint: tr('詳情：專輯的名稱，沒有標籤時用資料夾名稱'),
      icon: 'music',
      group: 'music',
    },
    {
      value: 'albumArtist',
      label: tr('演出者'),
      hint: tr('詳情：專輯的演出者'),
      icon: 'music',
      group: 'music',
    },
    {
      value: 'albumYear',
      label: tr('年份'),
      hint: tr('詳情：專輯的年份（播客不顯示）'),
      icon: 'music',
      group: 'music',
    },
    {
      value: 'trackCount',
      label: tr('曲數'),
      hint: tr('詳情：曲數（播客顯示集數）'),
      icon: 'music',
      group: 'music',
    },
    {
      value: 'totalLength',
      label: tr('總長度'),
      hint: tr('詳情：專輯的總長度，讀完才顯示'),
      icon: 'music',
      group: 'music',
    },
    {
      value: 'videoCount',
      label: tr('影片數'),
      hint: tr('詳情：資料夾裡的影片數'),
      icon: 'video',
      group: 'video',
    },
    {
      value: 'bookTitle',
      label: tr('書名'),
      hint: tr('詳情：只有一本 EPUB 的資料夾顯示它的書名'),
      icon: 'book',
      group: 'book',
    },
    {
      value: 'bookAuthor',
      label: tr('作者'),
      hint: tr('詳情：只有一本 EPUB 的資料夾顯示它的作者'),
      icon: 'book',
      group: 'book',
    },
    {
      value: 'readProgress',
      label: tr('閱讀進度'),
      hint: tr('最近讀的文字書讀到的百分比'),
      icon: 'book',
      group: 'book',
    },
    {
      value: 'lastRead',
      label: tr('最後閱讀'),
      hint: tr('最近讀的文字書讀到的百分比'),
      icon: 'book',
      group: 'book',
    },
    {
      value: 'pages',
      label: tr('頁數'),
      hint: tr('詳情：漫畫的頁數'),
      icon: 'book',
      group: 'book',
    },
    {
      value: 'readPage',
      label: tr('讀到第幾頁'),
      hint: tr('詳情：漫畫讀到的頁'),
      icon: 'book',
      group: 'book',
    },
  ]
}

export function systemInfoGroups() {
  const entries = systemInfoEntries()
  const groups: { id: SystemInfoMeta['group']; label: string }[] = [
    { id: 'general', label: tr('一般') },
    { id: 'game', label: tr('遊戲') },
    { id: 'music', label: tr('專輯') },
    { id: 'video', label: tr('影片') },
    { id: 'book', label: tr('書籍') },
  ]
  return groups.map(({ id, label }) => ({
    group: label,
    items: entries.filter((e) => e.group === id).map((e) => ({ value: e.value, label: e.label })),
  }))
}

export function systemInfoEntry(key: string): SystemInfoMeta | undefined {
  return systemInfoEntries().find((entry) => entry.value === key)
}
