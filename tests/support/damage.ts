// Damaged copies of good files (R-653): what reads files of unknown origin must neither stop the program nor hang on
// them. The same seed gives the same copies, so a bad one can be made again.
import fs from 'node:fs/promises'
import path from 'node:path'

export function randomOf(seed: number) {
  let state = seed
  return (below: number) => {
    state = (state * 1103515245 + 12345) % 2147483648
    return state % below
  }
}

// A few bytes changed, most of them near the start, where formats keep their sizes; every fourth copy is cut short too.
export function damage(good: Buffer, random: (below: number) => number): Buffer {
  const bytes = Buffer.from(good)
  if (!bytes.length) return bytes
  const start = Math.min(bytes.length, 600)
  for (let left = 1 + random(12); left > 0; left--) {
    const at = random(4) ? random(start) : random(bytes.length)
    bytes[at] = [0, 255, 127, 128, random(256)][random(5)]
  }
  return random(4) ? bytes : bytes.subarray(0, random(bytes.length))
}

// Has `read` open damaged copies, one after another. An error is a good answer; a read that takes longer than
// `seconds` is not, and the error then names the copy, which stays in `folder`. With every test running on a hard disk a
// good read can wait there for more than 5 s, so the limit is far above that; a reader that hangs never ends anyway.
export async function readDamaged(
  goodFiles: string[],
  folder: string,
  { copies = 200, seed = 1, seconds = 20 },
  read: (file: string) => Promise<unknown>
) {
  const random = randomOf(seed)
  let understood = 0
  for (let n = 0; n < copies; n++) {
    const good = goodFiles[n % goodFiles.length]
    const file = path.join(folder, `${n}`, path.basename(good))
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, damage(await fs.readFile(good), random))
    let timer: NodeJS.Timeout | undefined
    const late = new Promise((_, reject) => {
      const text = `copy ${n} (seed ${seed}) is not read within ${seconds} s: ${file}`
      timer = setTimeout(() => reject(new Error(text)), seconds * 1000)
    })
    const answer = read(file).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        // The program that reads is gone (morph-core.exe, tests/support/core.ts).
        if (error.code === 'EHOST' && error.message === '視窗已關閉') {
          throw new Error(`copy ${n} (seed ${seed}) ended the program: ${file}`)
        }
        return false
      }
    )
    try {
      if (await Promise.race([answer, late])) understood++
    } finally {
      clearTimeout(timer)
    }
    await fs.rm(path.dirname(file), { recursive: true, force: true })
    // Tells the runner (scripts/test-process.mjs) that this long test is not stuck.
    process.send?.({ progress: true })
  }
  return understood
}
