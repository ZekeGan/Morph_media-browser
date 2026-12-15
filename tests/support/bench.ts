// Performance benchmark script for comparing batches (R-581).
// Measures: startup to first paint, opening 1,000 folders, scroll FPS, process memory, and bundle size.
//   tsx tests/support/bench.ts [--runs 1] [--folders 1000] [--out path.json] [--compare base.json] [--json]
// Needs a current build (`pnpm build`).
import fs from 'node:fs/promises'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { _electron as electron } from 'playwright-core'

import { Library } from '../../src/backend/library'
import { closeApp, removeTestRoot, testEnv, withoutFlush } from './app'

type BundleMetrics = {
  mainJsKB: number
  rendererIndexJsKB: number
  rendererTotalJsKB: number
  rendererIndexCssKB: number
  rendererTotalCssKB: number
}

type RunMetrics = {
  firstWindowMs: number
  firstPaintMs: number
  open1000Ms: number
  scrollFps: number
  scrollFrameP95Ms: number
  scrollDroppedFrames: number
  memoryTotalMB: number
  memoryMainMB: number
  memoryRendererMB: number
  jsHeapMB: number | null
}

type BenchReport = {
  timestamp: string
  folders: number
  runs: number
  index1000Ms: number
  bundle: BundleMetrics
  median: RunMetrics
  samples: RunMetrics[]
}

const args = process.argv.slice(2)
const option = (name: string) => {
  const index = args.indexOf('--' + name)
  return index >= 0 ? args[index + 1] : undefined
}
const runs = Math.max(1, Number(option('runs') ?? 1))
const folderCount = Math.max(10, Number(option('folders') ?? 1000))
const outPath = option('out') ?? path.resolve('.test-output/bench/latest.json')
const comparePath = option('compare')
const jsonOnly = args.includes('--json')

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9X8AAAAASUVORK5CYII=',
  'base64'
)

const round = (value: number, digits = 1) => Number(value.toFixed(digits))

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

const percentile = (values: number[], p: number) => {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)
  return sorted[Math.max(0, idx)]
}

async function readBundleMetrics(): Promise<BundleMetrics> {
  const mainStat = await fs.stat(path.resolve('.output/app/main/main.js'))
  const assetsDir = path.resolve('.output/app/renderer/assets')
  const entries = await fs.readdir(assetsDir)
  let rendererIndexJs = 0
  let rendererTotalJs = 0
  let rendererIndexCss = 0
  let rendererTotalCss = 0
  for (const name of entries) {
    const { size } = await fs.stat(path.join(assetsDir, name))
    if (name.endsWith('.js')) {
      rendererTotalJs += size
      if (name.startsWith('index-')) rendererIndexJs += size
    } else if (name.endsWith('.css')) {
      rendererTotalCss += size
      if (name.startsWith('index-')) rendererIndexCss += size
    }
  }
  return {
    mainJsKB: round(mainStat.size / 1024),
    rendererIndexJsKB: round(rendererIndexJs / 1024),
    rendererTotalJsKB: round(rendererTotalJs / 1024),
    rendererIndexCssKB: round(rendererIndexCss / 1024),
    rendererTotalCssKB: round(rendererTotalCss / 1024),
  }
}

async function createFixture(root: string, count: number) {
  const media = path.join(root, 'Library')
  const local = path.join(root, 'local')
  await fs.mkdir(media, { recursive: true })
  const batchSize = 50
  for (let start = 1; start <= count; start += batchSize) {
    const end = Math.min(count, start + batchSize - 1)
    await Promise.all(
      Array.from({ length: end - start + 1 }, async (_, offset) => {
        const index = start + offset
        const dir = path.join(media, `Folder ${String(index).padStart(4, '0')}`)
        await fs.mkdir(dir, { recursive: true })
        await fs.writeFile(path.join(dir, 'cover.png'), png)
      })
    )
  }
  const t0 = performance.now()
  const library = new Library(local, undefined, false)
  await library.init()
  await withoutFlush(() =>
    library.create(media, {
      name: 'Bench1000',
      scanAll: true,
      depth: { mode: 'through', level: 1 },
    })
  )
  const index1000Ms = round(performance.now() - t0)
  return { local, index1000Ms }
}

async function runOnce(local: string): Promise<RunMetrics> {
  const tStart = performance.now()
  const app = await electron.launch({ args: ['.'], env: testEnv(local), timeout: 30000 })
  try {
    const page = await app.firstWindow()
    const firstWindowMs = performance.now() - tStart
    page.setDefaultTimeout(30000)
    await page.locator('.desktop-shell').waitFor({ state: 'visible' })
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
    )
    const firstPaintMs = performance.now() - tStart

    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setMinimumSize(0, 0)
      win.setBounds({ width: 1500, height: 900 })
    })

    const projectBtn = page.getByRole('button', { name: /Bench1000/ }).first()
    await projectBtn.waitFor({ state: 'visible' })
    const tOpen = performance.now()
    await projectBtn.click()
    await page.locator('.folder-card').first().waitFor({ state: 'visible' })
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
    )
    const open1000Ms = performance.now() - tOpen

    const scrollStats = await page.evaluate(async () => {
      const scroller = document.querySelector<HTMLElement>('.browse-main')
      if (!scroller) return { deltas: [] as number[], elapsed: 0 }
      const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
      const totalFrames = 90
      const deltas: number[] = []
      let prev = performance.now()
      const start = prev
      for (let frame = 1; frame <= totalFrames; frame++) {
        await new Promise<void>((resolve) => {
          requestAnimationFrame((now) => {
            deltas.push(now - prev)
            prev = now
            const half = totalFrames / 2
            const progress = frame <= half ? frame / half : (totalFrames - frame) / half
            scroller.scrollTop = Math.round(maxScroll * progress)
            resolve()
          })
        })
      }
      return { deltas, elapsed: performance.now() - start }
    })

    const scrollFps =
      scrollStats.elapsed > 0 ? (scrollStats.deltas.length * 1000) / scrollStats.elapsed : 0
    const scrollFrameP95Ms = percentile(scrollStats.deltas, 95)
    const scrollDroppedFrames = scrollStats.deltas.filter((dt) => dt > 25).length

    const metrics = await app.evaluate(({ app: electronApp }) =>
      electronApp.getAppMetrics().map((proc) => ({
        type: proc.type,
        workingSetKB: proc.memory.workingSetSize,
      }))
    )
    const memoryTotalMB = metrics.reduce((sum, proc) => sum + proc.workingSetKB, 0) / 1024
    const memoryMainMB =
      metrics
        .filter((proc) => proc.type === 'Browser')
        .reduce((sum, proc) => sum + proc.workingSetKB, 0) / 1024
    const memoryRendererMB =
      metrics
        .filter((proc) => proc.type === 'Tab')
        .reduce((sum, proc) => sum + proc.workingSetKB, 0) / 1024

    const jsHeapMB = await page.evaluate(() => {
      const mem = (globalThis.performance as unknown as { memory?: { usedJSHeapSize: number } })
        .memory
      return mem ? mem.usedJSHeapSize / (1024 * 1024) : null
    })

    return {
      firstWindowMs: round(firstWindowMs),
      firstPaintMs: round(firstPaintMs),
      open1000Ms: round(open1000Ms),
      scrollFps: round(scrollFps),
      scrollFrameP95Ms: round(scrollFrameP95Ms),
      scrollDroppedFrames,
      memoryTotalMB: round(memoryTotalMB),
      memoryMainMB: round(memoryMainMB),
      memoryRendererMB: round(memoryRendererMB),
      jsHeapMB: jsHeapMB === null ? null : round(jsHeapMB),
    }
  } finally {
    await closeApp(app)
  }
}

function summarize(samples: RunMetrics[]): RunMetrics {
  const heapValues = samples.map((s) => s.jsHeapMB).filter((v): v is number => v !== null)
  return {
    firstWindowMs: round(median(samples.map((s) => s.firstWindowMs))),
    firstPaintMs: round(median(samples.map((s) => s.firstPaintMs))),
    open1000Ms: round(median(samples.map((s) => s.open1000Ms))),
    scrollFps: round(median(samples.map((s) => s.scrollFps))),
    scrollFrameP95Ms: round(median(samples.map((s) => s.scrollFrameP95Ms))),
    scrollDroppedFrames: Math.round(median(samples.map((s) => s.scrollDroppedFrames))),
    memoryTotalMB: round(median(samples.map((s) => s.memoryTotalMB))),
    memoryMainMB: round(median(samples.map((s) => s.memoryMainMB))),
    memoryRendererMB: round(median(samples.map((s) => s.memoryRendererMB))),
    jsHeapMB: heapValues.length ? round(median(heapValues)) : null,
  }
}

function formatDelta(before: number, after: number, unit: string, lowerIsBetter = true) {
  const diff = after - before
  const pct = before !== 0 ? (diff / before) * 100 : 0
  const sign = diff > 0 ? '+' : ''
  const tag =
    Math.abs(pct) < 2 ? '' : (lowerIsBetter ? diff < 0 : diff > 0) ? ' [better]' : ' [worse]'
  return `${before}${unit} -> ${after}${unit} (${sign}${round(diff)}${unit}, ${sign}${round(pct)}%)${tag}`
}

function printReport(report: BenchReport, baseline?: BenchReport) {
  const m = report.median
  const b = report.bundle
  console.log(`\n=== M:orph Benchmark (${report.folders} folders, ${report.runs} run(s)) ===`)
  console.log(`Startup (firstWindow / firstPaint): ${m.firstWindowMs} ms / ${m.firstPaintMs} ms`)
  console.log(`Index ${report.folders} folders:             ${report.index1000Ms} ms`)
  console.log(`Open ${report.folders} folders:              ${m.open1000Ms} ms`)
  console.log(
    `Scroll (90 frames):                 ${m.scrollFps} fps (p95 ${m.scrollFrameP95Ms} ms, dropped ${m.scrollDroppedFrames})`
  )
  console.log(
    `Memory (total / main / renderer):   ${m.memoryTotalMB} MB / ${m.memoryMainMB} MB / ${m.memoryRendererMB} MB` +
      (m.jsHeapMB !== null ? ` (JS heap ${m.jsHeapMB} MB)` : '')
  )
  console.log(
    `Bundle (index JS / CSS / main):     ${b.rendererIndexJsKB} KB / ${b.rendererIndexCssKB} KB / ${b.mainJsKB} KB`
  )
  if (baseline) {
    console.log(`\n--- Comparison vs ${comparePath} ---`)
    console.log(
      `firstPaintMs:       ${formatDelta(baseline.median.firstPaintMs, m.firstPaintMs, ' ms')}`
    )
    console.log(
      `open1000Ms:         ${formatDelta(baseline.median.open1000Ms, m.open1000Ms, ' ms')}`
    )
    console.log(
      `scrollFps:          ${formatDelta(baseline.median.scrollFps, m.scrollFps, ' fps', false)}`
    )
    console.log(
      `scrollFrameP95Ms:   ${formatDelta(baseline.median.scrollFrameP95Ms, m.scrollFrameP95Ms, ' ms')}`
    )
    console.log(
      `memoryTotalMB:      ${formatDelta(baseline.median.memoryTotalMB, m.memoryTotalMB, ' MB')}`
    )
    console.log(
      `rendererIndexJsKB:  ${formatDelta(baseline.bundle.rendererIndexJsKB, b.rendererIndexJsKB, ' KB')}`
    )
    console.log(
      `rendererIndexCssKB: ${formatDelta(baseline.bundle.rendererIndexCssKB, b.rendererIndexCssKB, ' KB')}`
    )
  }
}

const base = path.resolve('.test-output')
await fs.mkdir(base, { recursive: true })
const root = await fs.mkdtemp(path.join(base, 'bench-'))
try {
  const bundle = await readBundleMetrics()
  const { local, index1000Ms } = await createFixture(root, folderCount)
  const samples: RunMetrics[] = []
  for (let i = 0; i < runs; i++) {
    samples.push(await runOnce(local))
  }
  const report: BenchReport = {
    timestamp: new Date().toISOString(),
    folders: folderCount,
    runs,
    index1000Ms,
    bundle,
    median: summarize(samples),
    samples,
  }
  await fs.mkdir(path.dirname(outPath), { recursive: true })
  await fs.writeFile(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8')
  const baseline = comparePath
    ? (JSON.parse(await fs.readFile(comparePath, 'utf8')) as BenchReport)
    : undefined
  if (jsonOnly) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    printReport(report, baseline)
    console.log(`\nSaved: ${outPath}`)
  }
} finally {
  await removeTestRoot(root)
}
