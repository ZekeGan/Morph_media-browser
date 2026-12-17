import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { test } from 'node:test'

import { parseQuery, queryField } from '../src/shared/query'

const attempt = (run: () => unknown) => {
  try {
    return run()
  } catch (error) {
    return { error: (error as Error).message }
  }
}

test('R-642: search lines give the answers the Rust index is held to', async () => {
  const cases = JSON.parse(await fs.readFile('tests/fixtures/search-queries.json', 'utf8'))
  for (const { query, error, groups } of cases.parse) {
    const parsed = attempt(() => JSON.parse(JSON.stringify(parseQuery(query))))
    assert.deepEqual(parsed, error ? { error } : groups, query)
  }
  for (const { key, answer } of cases.keys) {
    assert.deepEqual(
      attempt(() => queryField(key, cases.fields)),
      answer,
      key
    )
  }
})
