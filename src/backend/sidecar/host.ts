// R-628: the sidecar's two ways out. Native work (dialogs, the shell, the clipboard, DPAPI, thumbnails) and the file
// work done by Rust go to the Tauri host over stdout and stdin (../core.ts, rust/src/native.rs). Work only the page
// can do (decoding a picture) and events for the page go over the page's event stream (/events), answered at
// /page-reply.
import { randomUUID } from 'node:crypto'

import { HostLine } from '../core'

type Send = (event: string, data: unknown) => void

const waitingPage = new Map<
  string,
  { resolve: (value: unknown) => void; reject: (error: Error) => void }
>()
let send: Send | undefined

// Files dropped on the page, by the id the page gave them. The host sends the path here, never to the page.
const drops = new Map<string, string>()
const waitingDrops = new Map<string, (file: string) => void>()

function dropped(id: string, file: string) {
  const waiting = waitingDrops.get(id)
  if (waiting) waiting(file)
  else drops.set(id, file)
  setTimeout(() => drops.delete(id), 10_000).unref()
}

const line = new HostLine(
  (text) => process.stdout.write(text),
  ({ drop, path, net }) => {
    if (net) void answerNet(net as { id: string; url?: string })
    if (typeof drop === 'string') dropped(drop, typeof path === 'string' ? path : '')
  }
)

// stdin carries the host's messages; when it closes, the host is gone.
export function listenToHost(onClose: () => void) {
  line.listen(process.stdin)
  process.stdin.on('close', () => {
    line.close()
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

// Requests to websites: the JSON of the first address they start with, anything else 404. The host sends them here
// only in a test (rust/core/src/sources/net.rs).
let testPages: [start: string, body: unknown][] = []

function answerNet({ id, url }: { id: string; url?: string }) {
  const page = testPages.find(([start]) => url?.startsWith(start))
  const body = Buffer.from(page ? JSON.stringify(page[1]) : '').toString('base64')
  return line.ask('netReply', {
    id,
    ...(url ? { status: page ? 200 : 404, body } : { addresses: ['93.184.216.34'] }),
  })
}

export async function testHost(answers: Record<string, unknown> | null) {
  for (const [op, value] of Object.entries(answers ?? {})) {
    if (op === 'fetch') {
      testPages = value as typeof testPages
      await line.ask('netFake', {})
    } else testAnswers.set(op, value)
  }
  return testLog
}

export function hostOperation<T>(
  op: string,
  args: object = {},
  onEvent?: (event: never) => void
): Promise<T> {
  if (process.env.MEDIA_VIEWER_TEST_DATA) {
    testLog.push({ op, args: args as Record<string, unknown> })
    if (testAnswers.has(op)) {
      const answer = testAnswers.get(op)
      const error = (answer as { testError?: string } | null)?.testError
      return error ? Promise.reject(new Error(error)) : Promise.resolve(answer as T)
    }
  }
  return line.ask(op, args, onEvent)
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
