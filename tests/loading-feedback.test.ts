import assert from 'node:assert/strict'
import test from 'node:test'

import {
  FEEDBACK_DELAY,
  FEEDBACK_MINIMUM,
  isGlobalTask,
  nextFeedback,
} from '../src/ui/common/loadingFeedback'

test('R-680: a wait is shown only after the delay', () => {
  assert.deepEqual(nextFeedback('save', null, 0, 5000), { show: 'save', wait: FEEDBACK_DELAY })
  assert.equal(nextFeedback(null, null, 0, 5000), undefined)
  assert.equal(nextFeedback('save', 'save', 5000, 5100), undefined)
})

test('R-680: a shown sign stays for the minimum, then goes at once', () => {
  assert.deepEqual(nextFeedback(null, 'save', 5000, 5100), {
    show: null,
    wait: FEEDBACK_MINIMUM - 100,
  })
  assert.deepEqual(nextFeedback(null, 'save', 5000, 9000), { show: null, wait: 0 })
})

test('R-680: another action ends the shown sign before its own delay starts', () => {
  assert.deepEqual(nextFeedback('delete', 'save', 5000, 9000), { show: null, wait: 0 })
})

test('R-680: only work on the library or many folders uses the top bar', () => {
  for (const action of ['scan', 'createBackup', 'restoreBackup', 'cleanup', 'folderKinds']) {
    assert.ok(isGlobalTask(action), action)
  }
  for (const action of ['saveProject', 'attributes', 'cleanupPreview', 'snapshot', null]) {
    assert.ok(!isGlobalTask(action), String(action))
  }
})
