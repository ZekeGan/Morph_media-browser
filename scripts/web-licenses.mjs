// R-762: the license texts of every package whose code is in the window's page (React, Mantine, …). prepare-tauri.mjs
// writes them next to the program, beside those of the Rust crates.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

// These publish no license file; each takes the text of a package by the same authors that is in the page too.
const SAME_AUTHORS = {
  'react-compiler-runtime': 'react',
  'react-remove-scroll-bar': 'react-remove-scroll',
  'use-composed-ref': 'use-latest',
}

export async function writeWebLicenses(root, target) {
  // Vite's and Rolldown's own helpers are in the page too, under made-up module names.
  const viteManifest = createRequire(path.join(root, 'package.json')).resolve('vite/package.json')
  const rolldownManifest = createRequire(viteManifest).resolve('rolldown/package.json')
  const dirs = packageDirs(await bundledModules(root), {
    vite: path.dirname(viteManifest),
    rolldown: path.dirname(rolldownManifest),
  })
  // TypeScript's license file is the plain text of Apache-2.0.
  const typescript = createRequire(path.join(root, 'package.json')).resolve(
    'typescript/package.json'
  )
  writeFileSync(target, licenseText(dirs, ownText(path.dirname(typescript))))
  return dirs.length
}

// The bundler itself says what the page is made of: built in memory, so no earlier build is needed or changed.
async function bundledModules(root) {
  // vite.config.ts names its files relative to the project folder.
  process.chdir(root)
  const { build } = await import('vite')
  const result = await build({
    configFile: path.join(root, 'vite.config.ts'),
    logLevel: 'error',
    build: { write: false },
  })
  return [result]
    .flat()
    .flatMap(({ output }) => output)
    .flatMap((chunk) => chunk.moduleIds ?? [])
}

// The folders of the packages these modules come from. `tools` are those of the build's own helper modules.
export function packageDirs(moduleIds, tools) {
  const dirs = new Set()
  const imported = new Set()
  for (const moduleId of moduleIds) {
    const id = moduleId.replaceAll('\\', '/')
    // The last node_modules in the path: pnpm and nested installs have several.
    const dir = /^\0?(.*\/node_modules\/(?:@[^/]+\/)?[^/?]+)/.exec(id)?.[1]
    if (dir) dirs.add(dir)
    else if (id.startsWith('\0') && !id.startsWith('\0virtual:i18n')) {
      const tool = tools[id.slice(1).split('/')[0]]
      if (!tool) throw new Error(`Whose code is the module "${id.slice(1)}"? See web-licenses.mjs.`)
      dirs.add(tool)
    } else if (id.endsWith('.css')) {
      // A package that only a style sheet imports is inlined into it and is no module of its own.
      for (const [, name] of readFileSync(id, 'utf8').matchAll(
        /@import\s+['"]((?:@[\w.-]+\/)?\w[\w.-]*)/g
      )) {
        imported.add(name)
      }
    }
  }
  const names = new Set([...dirs].map((dir) => manifest(dir).name))
  for (const name of imported) {
    if (!names.has(name)) throw new Error(`${name} is only imported by CSS. See web-licenses.mjs.`)
  }
  return [...dirs]
}

export function licenseText(dirs, apacheText) {
  const packages = dirs
    .map((dir) => ({ ...manifest(dir), text: ownText(dir) }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))
  // Many packages carry the same text; each text is written once, under all its packages.
  const texts = new Map()
  const short = []
  for (const { name, version, license, text } of packages) {
    const lender = text ? undefined : packages.find((other) => other.name === SAME_AUTHORS[name])
    const used = text || lender?.text
    if (!used) {
      throw new Error(
        `${name} ${version} (${license}) is in the page but has no license text. See web-licenses.mjs.`
      )
    }
    const note = lender ? `; it has no license file, this is the text of ${lender.name}` : ''
    texts.set(used, [...(texts.get(used) ?? []), `${name} ${version} (${license}${note})`])
    // Some carry only the short notice, and Apache-2.0 wants the license itself in every copy.
    if (license === 'Apache-2.0' && !used.includes('TERMS AND CONDITIONS')) {
      short.push(`${name} ${version} (${license}, full text)`)
    }
  }
  if (short.length) texts.set(apacheText, short)
  const line = '='.repeat(80)
  return [...texts]
    .map(([text, names]) => `${line}\n${names.join('\n')}\n${line}\n\n${text}\n`)
    .join('\n')
}

function manifest(dir) {
  return JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'))
}

function ownText(dir) {
  return (
    readdirSync(dir)
      .filter((name) => /^(licen[cs]e|copying|notice|unlicense)/i.test(name))
      .filter((name) => !/\.(html|json|[cm]?[jt]s)$/i.test(name))
      .sort()
      .map((name) => readFileSync(path.join(dir, name), 'utf8').replaceAll('\r\n', '\n'))
      // Vite's file goes on with what is inside Vite itself, none of which reaches the page.
      .map((text) => text.split('# Licenses of bundled dependencies')[0].trim())
      .join('\n\n')
  )
}
