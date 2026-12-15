// Layer check (R-248): the renderer (src/ui/) runs sandboxed in the window, the backend (src/backend/) owns files and
// the system, src/electron/ is the Electron shell, and src/shared/ is plain logic all use. Not allowed:
//   src/ui/       importing src/backend/, src/electron/, Electron or Node built-ins
//   src/shared/   importing any other layer, Electron, Node built-ins, React or Mantine
//   src/backend/  importing src/ui/, src/electron/ or Electron (it also runs in the Tauri version)
// `import type` is allowed everywhere: types vanish at build time. Run by .githooks/pre-commit (about 0.1 s).
import fs from 'node:fs'
import { builtinModules } from 'node:module'
import path from 'node:path'

const root = path.resolve(
  path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')),
  '..'
)
const builtins = new Set(builtinModules.flatMap((name) => [name, 'node:' + name]))
const rules = {
  'src/ui': {
    folders: ['src/backend', 'src/electron'],
    packages: (name) => name === 'electron' || builtins.has(name),
  },
  'src/shared': {
    folders: ['src/ui', 'src/backend', 'src/electron'],
    packages: (name) =>
      name === 'electron' ||
      builtins.has(name) ||
      /^(react|react-dom)(\/|$)/.test(name) ||
      name.startsWith('@mantine/'),
  },
  // R-628: the backend also runs without Electron, in the Tauri version's Node sidecar.
  'src/backend': { folders: ['src/ui', 'src/electron'], packages: (name) => name === 'electron' },
  'src/electron': { folders: ['src/ui'], packages: () => false },
}
const files = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    return entry.isDirectory()
      ? files(full)
      : /\.(ts|tsx|mts|js|mjs)$/.test(entry.name)
        ? [full]
        : []
  })
// Static imports and re-exports (skipping `import type` / `export type`), side-effect imports and import().
const pattern =
  /(?:^|[;\n])\s*(?:import|export)\s+(type\s+)?(?:[^'"`;]*?\sfrom\s+)?['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g

const problems = []
for (const [layer, rule] of Object.entries(rules)) {
  for (const file of files(path.join(root, layer))) {
    const text = fs.readFileSync(file, 'utf8')
    for (const match of text.matchAll(pattern)) {
      if (match[1]) continue
      const spec = match[2] ?? match[3]
      const line =
        text.slice(0, match.index).split('\n').length + (text[match.index] === '\n' ? 1 : 0)
      const where = `${path.relative(root, file).replaceAll('\\', '/')}:${line}`
      if (spec.startsWith('.')) {
        const target = path
          .relative(root, path.resolve(path.dirname(file), spec))
          .split(path.sep)
          .slice(0, 2)
          .join('/')
        if (rule.folders.includes(target)) problems.push(`${where} imports ${target}/ (${spec})`)
      } else if (rule.packages(spec)) problems.push(`${where} imports ${spec}`)
    }
  }
}
if (problems.length) {
  console.error('Imports that cross process layers (see scripts/check-layers.mjs):')
  for (const problem of problems) console.error('  ' + problem)
  process.exit(1)
}
console.log('Layers: no imports cross src/ui, src/shared, src/backend and src/electron.')
