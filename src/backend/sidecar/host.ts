// R-628: the sidecar's two ways out. Native work (dialogs, the shell, the clipboard, DPAPI, video thumbnails) goes
// to the Tauri host: one `MORPH_HOST <json>` line on stdout, answered by one JSON line on stdin (rust/src/
// native.rs). Work only the page can do (decoding a picture) and events for the page go over the page's event
// stream (/events), answered at /page-reply.
import { randomUUID } from 'node:crypto'

type Reply = { ok: boolean; value?: unknown; error?: string }
type Send = (event: string, data: unknown) => void

const waitingHost = new Map<string, (reply: Reply) => void>()
const waitingPage = new Map<
  string,
  { resolve: (value: unknown) => void; reject: (error: Error) => void }
>()
let send: Send | undefined
let hostGone = false

// Files dropped on the page, by the id the page gave them. The host sends the path here, never to the page.
const drops = new Map<string, string>()
const waitingDrops = new Map<string, (file: string) => void>()

function receive(line: string) {
  try {
    const { id, drop, path, ...reply } = JSON.parse(line) as Reply & {
      id?: string
      drop?: string
      path?: string
    }
    if (drop) {
      const waiting = waitingDrops.get(drop)
      if (waiting) waiting(path ?? '')
      else drops.set(drop, path ?? '')
      setTimeout(() => drops.delete(drop), 10_000).unref()
    } else if (id) {
      waitingHost.get(id)?.(reply)
      waitingHost.delete(id)
    }
  } catch {
    // Not a message from the host.
  }
}

// stdin carries the host's messages; when it closes, the host is gone. Split at \n only: readline also splits at
// U+2028 and U+2029, which may be in a folder's name.
export function listenToHost(onClose: () => void) {
  let rest = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk: string) => {
    const lines = (rest + chunk).split('\n')
    rest = lines.pop()!
    lines.forEach(receive)
  })
  process.stdin.on('close', () => {
    hostGone = true
    for (const answer of waitingHost.values()) answer({ ok: false, error: '視窗已關閉' })
    waitingHost.clear()
    onClose()
  })
}

export function droppedFile(id: string): Promise<string> {
  const known = drops.get(id)
  if (known !== undefined) return Promise.resolve(known)
  return new Promise((resolve) => {
    const done = (file: string) => {
      clearTimeout(timer)
      waitingDrops.delete(id)
      resolve(file)
    }
    const timer = setTimeout(() => done(''), 5000)
    waitingDrops.set(id, done)
  })
}

// UI tests (MEDIA_VIEWER_TEST_DATA only): answers given beforehand for dialogs, and what was asked of the host.
const testAnswers = new Map<string, unknown>()
const testLog: { op: string; args: Record<string, unknown> }[] = []

// Requests to websites: the JSON of the first address they start with, anything else 404.
function stubFetch(pages: [start: string, body: unknown][]) {
  globalThis.fetch = async (input) => {
    const page = pages.find(([start]) => String(input).startsWith(start))
    return page ? new Response(JSON.stringify(page[1])) : new Response('', { status: 404 })
  }
}

export function testHost(answers: Record<string, unknown> | null) {
  for (const [op, value] of Object.entries(answers ?? {})) {
    if (op === 'fetch') stubFetch(value as [string, unknown][])
    else testAnswers.set(op, value)
  }
  return testLog
}

export function hostOperation<T>(op: string, args: Record<string, unknown> = {}): Promise<T> {
  if (process.env.MEDIA_VIEWER_TEST_DATA) {
    testLog.push({ op, args })
    if (testAnswers.has(op)) {
      const answer = testAnswers.get(op)
      const error = (answer as { testError?: string } | null)?.testError
      return error ? Promise.reject(new Error(error)) : Promise.resolve(answer as T)
    }
  }
  // Nobody answers any more; work that ends after the window must fail, not wait.
  if (hostGone) return Promise.reject(new Error('視窗已關閉'))
  const id = randomUUID()
  return new Promise<T>((resolve, reject) => {
    waitingHost.set(id, (reply) =>
      reply.ok ? resolve(reply.value as T) : reject(new Error(reply.error ?? op))
    )
    process.stdout.write(`MORPH_HOST ${JSON.stringify({ id, op, args })}\n`)
  })
}

export function connectPage(sender: Send): void {
  send = sender
}

// A reloaded page may connect before its old stream is seen to close; that close must not cut off the new one.
export function disconnectPage(sender: Send): void {
  if (send !== sender) return
  send = undefined
  for (const waiting of waitingPage.values()) waiting.reject(new Error('視窗已關閉'))
  waitingPage.clear()
}

export function pageOperation<T>(op: string, args: Record<string, unknown>): Promise<T> {
  if (!send) return Promise.reject(new Error('圖片解碼器尚未就緒'))
  const id = randomUUID()
  return new Promise<T>((resolve, reject) => {
    waitingPage.set(id, { resolve: resolve as (value: unknown) => void, reject })
    send!('page', { id, op, args })
  })
}

export function pageReply(id: string, value: unknown, error?: string): void {
  const waiting = waitingPage.get(id)
  if (!waiting) return
  waitingPage.delete(id)
  if (error) waiting.reject(new Error(error))
  else waiting.resolve(value)
}

export function emit(event: string, data: unknown): void {
  send?.(event, data ?? null)
}
