import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'

const version = JSON.parse(readFileSync('package.json', 'utf8')).version as string

const terminology: Record<string, Record<string, string>> = {
  'zh-TW': {
    CARD: '卡片',
    TABLE: '表格',
    TREE: '樹狀圖',
    CELL: '組件',
    ROOT: '根資料夾',
    ICON: '圖示',
    SELECT: '選擇器',
    Hover: '滑過',
  },
  'zh-CN': {
    CARD: '卡片',
    TABLE: '表格',
    TREE: '树状图',
    CELL: '组件',
    ROOT: '根文件夹',
    ICON: '图标',
    SELECT: '选择器',
    Hover: '悬停',
  },
  ja: {
    CARD: 'カード',
    TABLE: '表',
    TREE: 'ツリー',
    CELL: 'コンポーネント',
    ROOT: 'ルートフォルダー',
    ICON: 'アイコン',
    SELECT: '選択欄',
    Hover: 'ホバー',
  },
  en: {
    CARD: 'Cards',
    TABLE: 'Table',
    TREE: 'Tree',
    CELL: 'Component',
    ROOT: 'Root folder',
    ICON: 'Icon',
    SELECT: 'Selector',
    Hover: 'Hover',
  },
  es: {
    CARD: 'Tarjetas',
    TABLE: 'Tabla',
    TREE: 'Árbol',
    CELL: 'Componente',
    ROOT: 'Carpeta raíz',
    ICON: 'Icono',
    SELECT: 'Selector',
    Hover: 'Pasar el cursor',
  },
}

// R-584: split src/ui/i18n/messages.json into per-locale lazy chunks in renderer builds while keeping
// messages.json as the single source of truth and keeping synchronous loading in Node unit tests.
function localeChunksPlugin() {
  const loaderVirtual = '\0virtual:i18n-loader'
  const prefix = 'virtual:i18n/'
  const resolvedPrefix = '\0' + prefix
  const messagesPath = resolve('src/ui/i18n/messages.json')
  return {
    name: 'morph-locale-chunks',
    enforce: 'pre' as const,
    resolveId(source: string, importer?: string) {
      if (source === './loader' && importer?.replace(/\\/g, '/').includes('/i18n/index')) {
        return loaderVirtual
      }
      if (source.startsWith(prefix)) return '\0' + source
      return null
    },
    load(id: string) {
      if (id === loaderVirtual) {
        return `
const tables = {};
const inflight = {};
const importers = {
  'zh-TW': () => import('virtual:i18n/zh-TW'),
  'zh-CN': () => import('virtual:i18n/zh-CN'),
  ja: () => import('virtual:i18n/ja'),
  en: () => import('virtual:i18n/en'),
  es: () => import('virtual:i18n/es'),
};
export const getLocaleTable = (locale) => tables[locale];
export const loadLocaleTable = (locale) => {
  if (tables[locale]) return Promise.resolve(tables[locale]);
  if (!inflight[locale]) {
    inflight[locale] = importers[locale]().then((mod) => {
      tables[locale] = mod.default;
      return mod.default;
    });
  }
  return inflight[locale];
};
`
      }
      if (id.startsWith(resolvedPrefix)) {
        const locale = id.slice(resolvedPrefix.length)
        const messages = JSON.parse(readFileSync(messagesPath, 'utf8')) as Record<
          string,
          Record<string, string>
        >
        const terms = terminology[locale]
        const table: Record<string, string> = {}
        for (const [source, value] of Object.entries(messages)) {
          const translated = (locale === 'zh-TW' ? source : value[locale]).replace(
            /\b(CARD|TABLE|TREE|CELL|ROOT|ICON|SELECT|Hover)\b/g,
            (token) => terms[token]
          )
          // For zh-TW, t() falls back to source when undefined, so omit identical entries (~120 KB -> ~1 KB).
          if (locale !== 'zh-TW' || translated !== source) table[source] = translated
        }
        return `export default ${JSON.stringify(table)};`
      }
      return null
    },
  }
}

export default defineConfig({
  main: {
    build: {
      outDir: '.output/app/main',
      rollupOptions: { input: resolve('src/electron/main.ts') },
    },
  },
  preload: {
    build: {
      outDir: '.output/app/preload',
      rollupOptions: {
        input: resolve('src/electron/preload.ts'),
        output: { format: 'cjs', entryFileNames: 'preload.cjs' },
      },
    },
  },
  renderer: {
    root: resolve('src/ui'),
    plugins: [localeChunksPlugin(), react()],
    define: { __APP_VERSION__: JSON.stringify(version) },
    build: {
      outDir: resolve('.output/app/renderer'),
      rollupOptions: { input: resolve('src/ui/index.html') },
    },
  },
})
