// Node 24 synchronous module hook for running TypeScript unit tests with built-in type stripping (R-583).
// Resolves extensionless relative imports (.ts / /index.ts) and loads JSON imports without import attributes.
import { existsSync, readFileSync, statSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const reserved = new Set([
  'await',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'function',
  'if',
  'implements',
  'import',
  'in',
  'instanceof',
  'interface',
  'let',
  'new',
  'null',
  'package',
  'private',
  'protected',
  'public',
  'return',
  'static',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'typeof',
  'var',
  'void',
  'while',
  'with',
  'yield',
])
const tryExtensions = [
  '.ts',
  '.tsx',
  '.mts',
  '.js',
  '.mjs',
  '/index.ts',
  '/index.tsx',
  '/index.mts',
  '/index.js',
]
const require = createRequire(import.meta.url)
let tsCompiler

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.startsWith('file:') &&
      (specifier.startsWith('./') || specifier.startsWith('../'))
    ) {
      const base = resolve(dirname(fileURLToPath(context.parentURL)), specifier)
      if (!existsSync(base) || statSync(base).isDirectory()) {
        for (const ext of tryExtensions) {
          const candidate = base + ext
          if (existsSync(candidate) && statSync(candidate).isFile()) {
            return { url: pathToFileURL(candidate).href, shortCircuit: true }
          }
        }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url.startsWith('file:') && url.endsWith('.json') && !url.includes('/node_modules/')) {
      const raw = readFileSync(fileURLToPath(url), 'utf8')
      const parsed = JSON.parse(raw)
      const named =
        parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? Object.keys(parsed)
              .filter((k) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) && !reserved.has(k))
              .map((k) => `export const ${k} = data[${JSON.stringify(k)}];`)
              .join('\n')
          : ''
      return {
        format: 'module',
        source: `const data = ${raw};\nexport default data;\n${named}\n`,
        shortCircuit: true,
      }
    }
    if (url.startsWith('file:') && url.endsWith('.tsx')) {
      tsCompiler ??= require('typescript')
      const raw = readFileSync(fileURLToPath(url), 'utf8')
      const { outputText } = tsCompiler.transpileModule(raw, {
        compilerOptions: {
          module: tsCompiler.ModuleKind.ESNext,
          target: tsCompiler.ScriptTarget.ESNext,
          jsx: tsCompiler.JsxEmit.ReactJSX,
        },
      })
      return { format: 'module', source: outputText, shortCircuit: true }
    }
    return nextLoad(url, context)
  },
})
