import assert from 'node:assert/strict'
import { test } from 'node:test'

import { classifyError, errorMessage } from '../src/shared/notifications'

test('The "Error: " prefix is removed from user-facing messages', () => {
  assert.equal(errorMessage('Error: Error: 此資料夾尚未建立資料'), '此資料夾尚未建立資料')
  assert.equal(errorMessage('Error: 無法開啟'), '無法開啟')
  assert.equal(
    errorMessage('專案已建立，但群組保存失敗：Error: x'),
    '專案已建立，但群組保存失敗：Error: x'
  )
})

test('system errors are classified so the UI can say what to do next', () => {
  const kind = (text: string) => classifyError(errorMessage(text))
  assert.equal(kind("Error: EPERM: operation not permitted, rename 'C:\a' -> 'C:\b'"), 'permission')
  assert.equal(kind("EACCES: permission denied, open '/x'"), 'permission')
  assert.equal(kind('EBUSY: resource busy or locked'), 'busy')
  assert.equal(kind('ENOSPC: no space left on device'), 'diskFull')
  assert.equal(kind("ENOENT: no such file or directory, open 'x'"), 'missing')
  assert.equal(kind('存取被拒。 (os error 5)；已復原本次寫入'), 'permission')
  assert.equal(kind('The process cannot access the file. (os error 32)'), 'busy')
  assert.equal(kind('There is not enough space on the disk. (os error 112)'), 'diskFull')
  assert.equal(kind('系統找不到指定的路徑。 (os error 3)'), 'missing')
  assert.equal(kind('something else (os error 1234)'), 'unknown')
  assert.equal(kind('getaddrinfo ENOTFOUND img.example.test'), 'offline')
  assert.equal(kind('版本衝突，請重新載入'), 'conflict')
  assert.equal(
    kind('欄位不存在，無法複製'),
    'unknown',
    'app messages that are already clear are left alone'
  )
})
