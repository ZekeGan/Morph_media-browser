// Loaded into every test process (--import) so that a test that got stuck can say where (R-650). It remembers where the
// latest waits (timers, files, sockets, other programs) were started and tells the runner when asked. A process that
// does not answer is busy in a loop, not waiting.
import { createHook } from 'node:async_hooks'
import { findSourceMap } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(import.meta.dirname, '..')
const DEPTH = 40
const KEPT = 4
// Place → [file, line, column], the newest last. Waits that Node starts by itself (the tries of a delete, say) have no
// place in this project and leave the one that began them.
const latest = new Map()

const own = new Map()

function isOwn(file) {
  let known = own.get(file)
  if (known === undefined) {
    const name = file.startsWith('file:') ? fileURLToPath(file) : file
    const inside = path.relative(root, name).split(path.sep)[0]
    known = inside === 'src' || inside === 'tests'
    own.set(file, known)
  }
  return known
}

// This runs for every timer and file, so the stack is not turned into text.
function remember(_, calls) {
  for (const call of calls) {
    const file = call.getFileName()
    if (!file || !isOwn(file)) continue
    const place = [file, call.getLineNumber(), call.getColumnNumber()]
    const key = place.join(':')
    latest.delete(key)
    latest.set(key, place)
    if (latest.size > KEPT) latest.delete(latest.keys().next().value)
    return
  }
}

function shown([file, line, column]) {
  const original = findSourceMap(file)?.findEntry(line - 1, column - 1)
  const name = path.relative(root, file.startsWith('file:') ? fileURLToPath(file) : file)
  return `${name.split(path.sep).join('/')}:${(original?.originalLine ?? line - 1) + 1}`
}

if (process.send) {
  createHook({
    init(id, type) {
      if (type === 'PROMISE' || type === 'TickObject' || type === 'Microtask') return
      const { prepareStackTrace, stackTraceLimit } = Error
      Error.prepareStackTrace = remember
      Error.stackTraceLimit = DEPTH
      // Asking for the stack is what runs `remember`.
      void new Error().stack
      Error.prepareStackTrace = prepareStackTrace
      Error.stackTraceLimit = stackTraceLimit
    },
  }).enable()
  process.on('message', (message) => {
    if (message === 'where') process.send({ where: [...latest.values()].reverse().map(shown) })
  })
  // Listening alone must not keep a finished test running.
  process.channel.unref()
}
