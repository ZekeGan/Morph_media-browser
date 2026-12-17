// Where tests keep their folders: .test-output, or the place it points to. On a computer whose project is on a hard
// disk it can be a junction to a faster disk (docs/architecture/IMPLEMENTATION.md). The program answers with real
// paths, so tests start from the real one too.
import fs from 'node:fs'
import path from 'node:path'

fs.mkdirSync(path.resolve('.test-output'), { recursive: true })
export const testBase = fs.realpathSync.native(path.resolve('.test-output'))
