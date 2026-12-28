// Runs one test file in its own process and stops it as soon as it is stuck (R-650), for the runners of unit and UI
// tests. Stuck: nothing happened for much longer than that file ever took before.
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const timesFile = path.resolve('node_modules/.cache/morph/test-times.json')
const KEPT = 5
const TIMES_LONGER = 3
const ANSWER_MS = 2000

// How long each file went without anything happening, in its last few good runs, in seconds.
function readTimes() {
  try {
    return JSON.parse(readFileSync(timesFile, 'utf8'))
  } catch {
    // The first run, or a broken file: learnt again.
    return {}
  }
}

const times = readTimes()

// `least`: never stopped sooner; `unknown`: for a file without a good run yet.
export function limitFor(name, { least, unknown }, known = times) {
  const seconds = known[name]
  return seconds?.length ? Math.max(least, TIMES_LONGER * Math.max(...seconds)) : unknown
}

export function remember(name, seconds) {
  times[name] = [...(times[name] ?? []), Math.round(seconds * 10) / 10].slice(-KEPT)
}

export function saveTimes() {
  mkdirSync(path.dirname(timesFile), { recursive: true })
  writeFileSync(timesFile, JSON.stringify(times))
}

// How long a whole file took in its last good run, kept beside the times above under a name no file has.
const lengthOf = (name) => 'length of ' + name

export function rememberLength(name, seconds) {
  times[lengthOf(name)] = [seconds]
}

// The longest first; a file without a good run yet comes before all, as it may be long.
export function byLength(names, known = times) {
  const length = (name) => known[lengthOf(name)]?.[0] ?? Infinity
  return names
    .map((name) => ({ name, length: length(name) }))
    .sort((a, b) => (a.length === b.length ? 0 : b.length - a.length))
    .map(({ name }) => name)
}

// Only this test's own process tree (node, its window and helpers); tests beside it go on (R-582).
function killTree(pid) {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' })
    return
  }
  try {
    process.kill(-pid, 'SIGKILL')
  } catch {
    // Ended by itself meanwhile.
  }
}

const tools = ['--experimental-transform-types', '--no-warnings']
const hooks = ['--import', './scripts/node-ts-hooks.mjs', '--import', './scripts/test-child.mjs']

// `limit`: seconds without progress. Answers { status, output, stuck, quiet }; stuck is undefined or what is known about
// where it stopped, quiet the longest time without progress, in seconds.
export function runTest({ args, env = {}, limit }) {
  return new Promise((resolve) => {
    let output = ''
    let stuck
    let quiet = 0
    let last = Date.now()
    const running = new Map()
    const child = spawn(process.execPath, [...tools, ...hooks, ...args], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      detached: process.platform !== 'win32',
    })
    const progress = () => {
      quiet = Math.max(quiet, (Date.now() - last) / 1000)
      last = Date.now()
    }
    const stop = () => {
      clearInterval(watch)
      const names = [...running].map(([name, line]) => `Test: ${name} (line ${line})`)
      stuck = [
        `No progress for ${Math.round(limit)}s; stopped.`,
        ...(names.length ? names : args.includes('--test-reporter') ? ['Between two tests'] : []),
      ]
      const end = () => {
        clearTimeout(answer)
        killTree(child.pid)
      }
      const answer = setTimeout(() => {
        stuck.push('It does not answer: busy in a loop, not waiting.')
        end()
      }, ANSWER_MS)
      child.once('where', (where) => {
        stuck.push(
          where.length ? 'Last waits, the newest first:\n    ' + where.join('\n    ') : 'Waiting.'
        )
        end()
      })
      child.send('where', () => {})
    }
    const watch = setInterval(() => {
      if (Date.now() - last > limit * 1000) stop()
    }, 500)
    child.on('message', (message) => {
      if (message.where) child.emit('where', message.where)
      if (message.starts) running.set(message.starts, message.line)
      if (message.ends) running.delete(message.ends)
      if (message.starts || message.ends || message.progress) progress()
    })
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8').on('data', (chunk) => {
        output += chunk
      })
    }
    child.on('error', (error) => {
      output += '\n' + String(error)
    })
    child.on('close', (status) => {
      clearInterval(watch)
      progress()
      resolve({ status: stuck ? null : status, output, stuck: stuck?.join('\n  '), quiet })
    })
  })
}
