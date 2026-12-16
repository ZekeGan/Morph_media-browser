// R-630: the license texts of what the Tauri version carries besides the npm packages: Node.js itself and every Rust
// crate compiled into morph.exe. prepare-tauri.mjs writes them next to the program.
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export function nodeLicense() {
  // Next to node.exe on Windows, one folder up where Node keeps its programs in bin/.
  const dir = path.dirname(process.execPath)
  const file = [path.join(dir, 'LICENSE'), path.join(dir, '..', 'LICENSE')].find(existsSync)
  if (!file) throw new Error('No LICENSE next to ' + process.execPath)
  return readFileSync(file, 'utf8')
}

export function writeRustLicenses(manifest, target) {
  const metadata = JSON.parse(
    execFileSync(
      'cargo',
      [
        'metadata',
        '--format-version=1',
        '--locked',
        '--filter-platform=x86_64-pc-windows-msvc',
        '--manifest-path',
        manifest,
      ],
      { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }
    )
  )
  // Only what is compiled in: build-time and test-time crates are not part of the program.
  const nodes = new Map(metadata.resolve.nodes.map((node) => [node.id, node]))
  const used = new Set()
  const visit = (id) => {
    if (used.has(id)) return
    used.add(id)
    for (const dep of nodes.get(id).deps) {
      if (dep.dep_kinds.some(({ kind }) => kind === null)) visit(dep.pkg)
    }
  }
  visit(metadata.resolve.root)
  // Many crates carry the same text; each text is written once, under all its crates.
  const texts = new Map()
  for (const crate of metadata.packages) {
    // Without a source it is one of M:orph's own.
    if (!used.has(crate.id) || !crate.source) continue
    const dir = path.dirname(crate.manifest_path)
    const files = readdirSync(dir).filter((name) =>
      /^(licen[cs]e|copying|notice|unlicense)/i.test(name)
    )
    const name = `${crate.name} ${crate.version} (${crate.license ?? 'see its text'})`
    const found = files
      .map((file) => path.join(dir, file))
      .filter((file) => !/\.(html|toml|json)$/i.test(file))
      .flatMap((file) => {
        try {
          return [readFileSync(file, 'utf8').replaceAll('\r\n', '\n').trim()]
        } catch {
          return []
        }
      })
    const text = found.length
      ? found.join('\n\n')
      : `Licensed under ${crate.license}. ${crate.authors.join(', ')} ${crate.repository ?? ''}`.trim()
    texts.set(text, [...(texts.get(text) ?? []), name])
  }
  const line = '='.repeat(80)
  writeFileSync(
    target,
    [...texts]
      .map(([text, names]) => `${line}\n${names.join('\n')}\n${line}\n\n${text}\n`)
      .join('\n')
  )
}
