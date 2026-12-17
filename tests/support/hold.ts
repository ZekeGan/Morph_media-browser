// Another program holding a file or a folder, so that changing it really fails (an antivirus scan, an open terminal).
import { type ChildProcess, spawn } from 'node:child_process'
import { once } from 'node:events'

async function held(child: ChildProcess) {
  child.stderr?.resume()
  await once(child.stdout!, 'data')
  return async () => {
    const gone = once(child, 'exit')
    child.kill()
    await gone
  }
}

// The file can still be read, but not replaced or deleted, until the answer is called.
export function holdFile(file: string) {
  const open = `$f = [IO.File]::Open($env:HELD, 'Open', 'Read', 'Read'); 'held'; Start-Sleep 60`
  return held(
    spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', open], {
      env: { ...process.env, HELD: file },
      windowsHide: true,
    })
  )
}

// The folder can be filled and emptied, but not removed.
export function holdFolder(dir: string) {
  const wait = `console.log('held'); setTimeout(() => {}, 60000)`
  return held(spawn(process.execPath, ['-e', wait], { cwd: dir, windowsHide: true }))
}
