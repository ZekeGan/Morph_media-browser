import { spawn } from 'node:child_process'
import path from 'node:path'

import { message, resolveMetaDir, safePath } from './files'

// R-632: who reads and sets the hidden attribute, which Node cannot. The Tauri host does it itself (rust/src/native.rs);
// without a host that can, one long-lived PowerShell helper answers everything. PowerShell's own start-up costs more
// than a second, so it is started once, ahead of the first use: it reads one JSON request per line (a directory to
// list, or an array of directories to hide) and writes one JSON line back. If it dies or times out it is simply
// started again for the next request.
export interface HiddenAttributes {
  // The names in a directory that are hidden or system files.
  list(directory: string): Promise<unknown>
  // Hides directories; resolves to those that could not be hidden.
  hide(directories: string[]): Promise<unknown>
}

let attributes: HiddenAttributes | undefined

export function setHiddenAttributes(value: HiddenAttributes | undefined) {
  attributes = value && {
    list: (directory) => inTime(value.list(directory), LIST_LIMIT),
    hide: (directories) => inTime(value.hide(directories), HIDE_LIMIT),
  }
}

// A network share that no longer answers must not hold up a listing or a scan for good.
function inTime(answer: Promise<unknown>, limit: Limit) {
  return new Promise<unknown>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(limit.text)), limit.ms)
    answer.then(resolve, reject).finally(() => clearTimeout(timer))
  })
}

// Paths are data on stdin, never interpolated into PowerShell source or wildcards.
const helperScript = `[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$ErrorActionPreference = 'Stop'
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  try {
    $request = ConvertFrom-Json $line
    if ($request.list) {
      $result = @((New-Object IO.DirectoryInfo($request.list)).GetFileSystemInfos() | Where-Object { $_.Attributes -band ([IO.FileAttributes]::Hidden -bor [IO.FileAttributes]::System) } | ForEach-Object { $_.Name })
    } else {
      $result = @()
      foreach ($item in $request.hide) {
        try {
          $attrs = [IO.File]::GetAttributes($item)
          if (($attrs -band [IO.FileAttributes]::ReparsePoint) -or -not ($attrs -band [IO.FileAttributes]::Directory)) {
            throw 'Metadata path is not a regular directory'
          }
          if (-not ($attrs -band [IO.FileAttributes]::Hidden)) {
            [IO.File]::SetAttributes($item, ($attrs -bor [IO.FileAttributes]::Hidden))
          }
        } catch { $result += @{ path = $item; error = $_.Exception.Message } }
      }
    }
    [Console]::Out.WriteLine((ConvertTo-Json -InputObject $result -Compress))
  } catch { [Console]::Out.WriteLine((ConvertTo-Json -InputObject @{ error = $_.Exception.Message } -Compress)) }
}`

type Pending = {
  resolve: (line: string) => void
  reject: (error: Error) => void
  limit: Limit
  timer?: NodeJS.Timeout
}

let helper:
  | {
      child: ReturnType<typeof spawn>
      queue: Pending[]
      buffer: string
      fail: (error: Error) => void
    }
  | undefined

interface Limit {
  ms: number
  text: string
}

const LIST_LIMIT: Limit = { ms: 15000, text: '讀取隱藏屬性逾時' }
const HIDE_LIMIT: Limit = { ms: 30000, text: '設定隱藏屬性逾時' }

function startHelper() {
  const executable = path.join(
    process.env.SystemRoot ?? 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe'
  )
  const child = spawn(
    executable,
    [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(helperScript, 'utf16le').toString('base64'),
    ],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }
  )
  const state = { child, queue: [] as Pending[], buffer: '', fail }

  function fail(error: Error) {
    if (helper === state) helper = undefined
    for (const item of state.queue.splice(0)) {
      clearTimeout(item.timer)
      item.reject(error)
    }
    child.kill()
  }

  child.stdout!.setEncoding('utf8').on('data', (chunk: string) => {
    state.buffer += chunk
    for (let end = state.buffer.indexOf('\n'); end >= 0; end = state.buffer.indexOf('\n')) {
      const line = state.buffer
        .slice(0, end)
        .replace(/^\uFEFF/, '')
        .trim()
      state.buffer = state.buffer.slice(end + 1)
      const item = state.queue.shift()
      if (!item) continue
      clearTimeout(item.timer)
      item.resolve(line)
      watchFirst(state)
    }
    if (state.buffer.length > 8 * 1024 * 1024) fail(new Error('隱藏屬性清單過大'))
  })
  child.stderr!.setEncoding('utf8').on('data', () => {})
  child.on('error', fail)
  child.on('close', () => fail(new Error('無法讀取隱藏屬性')))
  child.stdin!.on('error', () => fail(new Error('無法讀取隱藏屬性')))
  // The helper must never keep the application (or a test run) alive on its own.
  child.unref()
  ;(child.stdin as unknown as { unref?: () => void }).unref?.()
  ;(child.stdout as unknown as { unref?: () => void }).unref?.()
  ;(child.stderr as unknown as { unref?: () => void }).unref?.()
  return state
}

// Start the helper ahead of its first use, so that use does not pay the start-up time.
export function warmHiddenHelper() {
  if (process.platform === 'win32' && !attributes) helper ??= startHelper()
}

async function askHelper(request: { list: string } | { hide: string[] }, limit: Limit) {
  const state = (helper ??= startHelper())
  const output = await new Promise<string>((resolve, reject) => {
    state.queue.push({ resolve, reject, limit })
    watchFirst(state)
    state.child.stdin!.write(JSON.stringify(request) + '\n')
  })
  const result: unknown = JSON.parse(output)
  if (result && typeof result === 'object' && !Array.isArray(result) && 'error' in result) {
    throw new Error(String((result as { error: unknown }).error))
  }
  return result
}

// Only the request being worked on runs out of time, not those waiting behind it.
function watchFirst(state: NonNullable<typeof helper>) {
  const first = state.queue[0]
  if (first && !first.timer) {
    first.timer = setTimeout(() => state.fail(new Error(first.limit.text)), first.limit.ms)
  }
}

const helperAttributes: HiddenAttributes = {
  list: (directory) => askHelper({ list: directory }, LIST_LIMIT),
  hide: (directories) => askHelper({ hide: directories }, HIDE_LIMIT),
}

export async function hiddenFileNames(directory: string): Promise<Set<string>> {
  if (process.platform !== 'win32') return new Set()
  const names = await (attributes ?? helperAttributes).list(directory)
  if (!Array.isArray(names) || !names.every((name) => typeof name === 'string')) {
    throw new Error('隱藏屬性結果不合法')
  }
  return new Set(names)
}

// A request must stay well below what PowerShell reads as one JSON text, and not hold up a listing for long.
const HIDE_BATCH = 200

export async function hideDirectories(dirs: string[]): Promise<{ dir: string; error: string }[]> {
  if (process.platform !== 'win32' || !dirs.length) return []
  const failures: { dir: string; error: string }[] = []
  const paths: string[] = []
  for (const dir of dirs) {
    try {
      const meta = await resolveMetaDir(dir)
      await safePath(dir, meta)
      paths.push(meta)
    } catch (error) {
      failures.push({ dir, error: message(error) })
    }
  }
  for (let at = 0; at < paths.length; at += HIDE_BATCH) {
    const batch = paths.slice(at, at + HIDE_BATCH)
    try {
      const reported = (await (attributes ?? helperAttributes).hide(batch)) as {
        path: string
        error: string
      }[]
      if (!Array.isArray(reported)) throw new Error('隱藏屬性結果不合法')
      failures.push(
        ...reported.map((item) => ({ dir: path.dirname(item.path), error: item.error }))
      )
    } catch (error) {
      failures.push(...batch.map((meta) => ({ dir: path.dirname(meta), error: message(error) })))
    }
  }
  return failures
}
