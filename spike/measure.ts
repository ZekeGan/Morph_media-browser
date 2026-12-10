// R-626 spike: the same steps in the released Electron app and in the Tauri spike, each with its own
// throw-away data folder: link a test media folder, list it, play each video, load each picture, and read
// the memory of the whole process tree (the app and every child it started).
//   pnpm exec tsx spike/measure.ts <electron Morph.exe> <tauri exe> <media folder> <work folder>
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { _electron as electron, chromium, type Page } from 'playwright-core'

const [electronExe, tauriExe, mediaRoot, work] = process.argv.slice(2)
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))

interface Memory {
  processes: number
  privateByProgramMB?: string
  workingSetMB: number
  privateMB: number
}

// Every process under root, by parent id; Working Set and private bytes summed.
function treeMemory(root: number): Memory {
  const script = `
$all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, WorkingSetSize, PrivatePageCount
$ids = New-Object System.Collections.Generic.HashSet[int]; [void]$ids.Add(${root})
do { $added = $false; foreach ($p in $all) { if ($ids.Contains([int]$p.ParentProcessId) -and $ids.Add([int]$p.ProcessId)) { $added = $true } } } while ($added)
$tree = $all | Where-Object { $ids.Contains([int]$_.ProcessId) }
"{0} {1} {2}" -f $tree.Count, ($tree | Measure-Object WorkingSetSize -Sum).Sum, ($tree | Measure-Object PrivatePageCount -Sum).Sum
$tree | Group-Object { (Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue).ProcessName } | ForEach-Object { "{0}={1}" -f $_.Name, [math]::Round(($_.Group | Measure-Object PrivatePageCount -Sum).Sum / 1MB) }`
  const [first, ...groups] = execFileSync('powershell', ['-NoProfile', '-Command', script], {
    encoding: 'utf8',
  })
    .trim()
    .split(/\r?\n/)
  const [count, ws, priv] = first.split(' ').map(Number)
  return {
    processes: count,
    workingSetMB: Math.round(ws / 2 ** 20),
    privateMB: Math.round(priv / 2 ** 20),
    privateByProgramMB: groups.join(' '),
  }
}

async function exercise(page: Page) {
  // tsx compiles the callback below with esbuild's __name helper, which the page does not have.
  await page.evaluate('window.__name=(target)=>target')
  return page.evaluate(async () => {
    type Item = { name: string; url?: string; kind?: string }
    const w = window as unknown as {
      media: { request(r: unknown): Promise<{ snapshot: { rows: { rowId: string; name: string }[] } }> }
      explorer: { request(r: unknown): Promise<{ items?: Item[]; files?: Item[] }> }
    }
    let rows = (await w.media.request({ action: 'snapshot' })).snapshot.rows
    if (!rows.length) {
      await w.media.request({ action: 'create', input: { name: 'Spike', depth: { mode: 'through', level: 2 }, scanAll: true } })
      for (let i = 0; i < 50 && rows.length < 3; i++) {
        await new Promise((done) => setTimeout(done, 200))
        rows = (await w.media.request({ action: 'snapshot' })).snapshot.rows
      }
    }
    const files = async (name: string) => {
      const row = rows.find((r) => r.name === name)!
      const reply = await w.explorer.request({ action: 'content', rowId: row.rowId, limit: 50 })
      return JSON.parse(JSON.stringify(reply)) as Record<string, unknown>
    }
    const urls = (reply: Record<string, unknown>) => {
      const found: { name: string; url: string }[] = []
      JSON.stringify(reply, (key, value) => {
        if (value && typeof value === 'object' && typeof value.url === 'string' && value.url.startsWith('media://file/')) {
          found.push({ name: value.name, url: value.url })
        }
        return value
      })
      return found
    }
    const videos = []
    for (const file of urls(await files('Videos'))) {
      const video = document.createElement('video')
      video.muted = true
      document.body.append(video)
      video.src = file.url
      const result = await new Promise<string>((done) => {
        const timer = setTimeout(() => done('timeout'), 6000)
        video.onerror = () => {
          clearTimeout(timer)
          done('error ' + video.error?.code)
        }
        video.onplaying = () =>
          setTimeout(() => {
            clearTimeout(timer)
            done(`plays ${video.videoWidth}x${video.videoHeight} t=${video.currentTime.toFixed(1)}`)
          }, 1500)
        void video.play().catch(() => {})
      })
      // Range: seek near the end and see it get there.
      if (result.startsWith('plays')) {
        video.currentTime = 18
        await new Promise((done) => setTimeout(done, 800))
      }
      videos.push({ name: file.name, result, seeked: video.currentTime.toFixed(1) })
      video.pause()
      video.remove()
    }
    let loaded = 0
    const pictures = urls(await files('Pictures'))
    await Promise.all(
      pictures.map(
        (file) =>
          new Promise<void>((done) => {
            const image = new Image()
            image.onload = () => {
              loaded++
              done()
            }
            image.onerror = () => done()
            image.src = file.url
          })
      )
    )
    return { rows: rows.map((r) => r.name), videos, pictures: `${loaded}/${pictures.length}` }
  })
}

async function runElectron() {
  const data = path.join(work, 'electron-data')
  await fs.rm(data, { recursive: true, force: true })
  const app = await electron.launch({
    executablePath: electronExe,
    env: { ...process.env, MEDIA_VIEWER_TEST_DATA: data, MEDIA_VIEWER_TEST_INTERACTIVE: '1' } as Record<string, string>,
    timeout: 60000,
  })
  await app.evaluate(({ dialog }, root) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [root] })) as typeof dialog.showOpenDialog
  }, mediaRoot)
  const page = await app.firstWindow()
  page.on('console', (message) => console.error('[electron page]', message.text()))
  page.on('close', () => console.error('[electron page] closed'))
  app.process().stderr?.on('data', (chunk) => console.error('[electron main]', String(chunk).trim()))
  await page.waitForLoadState('load')
  await sleep(8000)
  const idle = treeMemory(app.process().pid!)
  const result = await exercise(page)
  await page.reload()
  await sleep(8000)
  const afterUse = treeMemory(app.process().pid!)
  await app.close()
  return { idle, afterUse, result }
}

async function runTauri() {
  const data = path.join(work, 'tauri-data')
  await fs.rm(data, { recursive: true, force: true })
  const child = spawn(tauriExe, [], {
    env: {
      ...process.env,
      MORPH_SPIKE_DATA: data,
      MORPH_SPIKE_CHOOSE: mediaRoot,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=9333',
    },
    stdio: 'ignore',
  })
  let browser
  for (let i = 0; i < 60 && !browser; i++) {
    await sleep(500)
    browser = await chromium.connectOverCDP('http://127.0.0.1:9333').catch(() => undefined)
  }
  if (!browser) throw new Error('cannot reach WebView2 over CDP')
  const page = browser.contexts()[0].pages()[0]
  await page.waitForLoadState('load')
  await sleep(8000)
  const idle = treeMemory(child.pid!)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  const result = await exercise(page)
  await page.reload()
  await sleep(8000)
  const afterUse = treeMemory(child.pid!)
  const ui = await page.evaluate(() => document.body.innerText.slice(0, 200))
  await browser.close().catch(() => {})
  execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'])
  return { idle, afterUse, result, errors, ui }
}

const only = process.env.ONLY
const report = {
  electron: only === "tauri" ? undefined : await runElectron().catch((e) => String(e)),
  tauri: only === "electron" ? undefined : await runTauri().catch((e) => String(e)),
}
console.log(JSON.stringify(report, null, 2))
