// R-762: which packages' license texts go with the window's page, and what is written for them.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'

// @ts-expect-error - a plain .mjs tooling module without type declarations
import { licenseText, packageDirs } from '../scripts/web-licenses.mjs'
import { testFolder } from './support/workspace'

async function fakePackage(
  root: string,
  name: string,
  files: Record<string, string> = {},
  license = 'MIT'
) {
  const dir = path.join(root, 'node_modules', name)
  await fs.mkdir(dir, { recursive: true })
  const manifest = JSON.stringify({ name, version: '1.0.0', license })
  await fs.writeFile(path.join(dir, 'package.json'), manifest)
  for (const [file, text] of Object.entries(files)) await fs.writeFile(path.join(dir, file), text)
  return dir.replaceAll('\\', '/')
}

test('the packages of the page are those of its modules, with the build helpers', async (t) => {
  const root = await testFolder(t, 'web-licenses')
  const plain = await fakePackage(root, 'plain')
  const scoped = await fakePackage(root, '@scope/nested')
  await fakePackage(plain, '@scope/nested')
  const tool = await fakePackage(root, 'vite')
  const ids = [
    `${plain}/index.js`,
    `\0${plain}/index.js?commonjs-proxy`,
    `${plain}/node_modules/@scope/nested/esm/a.mjs`,
    `${root}/src/ui/main.tsx`,
    '\0virtual:i18n/en',
    '\0vite/preload-helper.js',
  ]
  assert.deepEqual(packageDirs(ids, { vite: tool }), [
    plain,
    `${plain}/node_modules/@scope/nested`,
    tool,
  ])
  assert.throws(() => packageDirs(['\0other/runtime.js'], {}), /other\/runtime\.js/)

  const sheet = path.join(root, 'style.css')
  await fs.writeFile(sheet, "@import '@scope/nested/a.css';\n@import './own.css';\n")
  assert.throws(() => packageDirs([sheet], {}), /@scope\/nested is only imported by CSS/)
  assert.equal(packageDirs([`${scoped}/index.js`, sheet], {}).length, 1)
})

test('one license text is written once, and a package without one stops the build', async (t) => {
  const root = await testFolder(t, 'web-licenses')
  const b = await fakePackage(root, 'b', { LICENSE: 'Same words\r\n' })
  const a = await fakePackage(root, 'a', { 'license.md': 'Same words', 'license.js': 'code' })
  const written = licenseText([b, a])
  assert.equal(written.split('Same words').length, 2)
  assert.match(written, /a 1\.0\.0 \(MIT\)\nb 1\.0\.0 \(MIT\)/)
  assert.doesNotMatch(written, /\r|code/)

  const bare = await fakePackage(root, 'bare')
  assert.throws(() => licenseText([a, bare]), /bare 1\.0\.0 \(MIT\).*no license text/)

  // Named in web-licenses.mjs: it takes the text of a package by the same authors.
  const react = await fakePackage(root, 'react', { LICENSE: 'Meta' })
  const runtime = await fakePackage(root, 'react-compiler-runtime')
  assert.match(licenseText([runtime, react]), /react-compiler-runtime 1\.0\.0 \(MIT; .*of react\)/)
  assert.throws(() => licenseText([runtime]), /no license text/)
})

test('a short Apache-2.0 notice gets the full license beside it, once', async (t) => {
  const root = await testFolder(t, 'web-licenses')
  const one = await fakePackage(root, 'one', { LICENSE: 'Licensed under Apache' }, 'Apache-2.0')
  const two = await fakePackage(root, 'two', { LICENSE: 'TERMS AND CONDITIONS' }, 'Apache-2.0')
  const written = licenseText([one, two], 'The whole license')
  assert.match(written, /one 1\.0\.0 \(Apache-2\.0, full text\)\n=+\n\nThe whole license/)
  assert.doesNotMatch(written, /two 1\.0\.0 \(Apache-2\.0, full/)
})
