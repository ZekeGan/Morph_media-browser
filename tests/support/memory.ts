import { execFileSync } from 'node:child_process'

// The sum over a program and everything it started: "private" is what it asked Windows for (the steadier number),
// "in use" the private working set, which Task Manager shows by default. In MB; parts are private MB per program.
export type Memory = { private: number; inUse: number; parts: Record<string, number> }

const script = `
$all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, PrivatePageCount, CreationDate
$use = @{}; Get-CimInstance Win32_PerfRawData_PerfProc_Process | ForEach-Object { $use[[int]$_.IDProcess] = [double]$_.WorkingSetPrivate }
$ids = New-Object System.Collections.Generic.HashSet[int]; [void]$ids.Add([int]$env:ROOT_PID)
do { $added = $false; foreach ($p in $all) { if ($ids.Contains([int]$p.ParentProcessId) -and $ids.Add([int]$p.ProcessId)) { $added = $true } } } while ($added)
$all | Where-Object { $ids.Contains([int]$_.ProcessId) } | ForEach-Object { "{0} {1} {2}" -f $_.Name, [double]$_.PrivatePageCount, $use[[int]$_.ProcessId] }`

export function memory(root: number): Memory {
  const lines = execFileSync('powershell', ['-NoProfile', '-Command', script], {
    encoding: 'utf8',
    env: { ...process.env, ROOT_PID: String(root) },
  })
  const result: Memory = { private: 0, inUse: 0, parts: {} }
  for (const line of lines.trim().split(/\r?\n/)) {
    const [name, bytes, used] = line.split(' ')
    const mb = Number(bytes) / 2 ** 20
    const part = name.replace(/\.exe$/i, '').toLowerCase()
    result.private += mb
    result.inUse += Number(used) / 2 ** 20
    result.parts[part] = Math.round((result.parts[part] ?? 0) + mb)
  }
  return {
    private: Math.round(result.private),
    inUse: Math.round(result.inUse),
    parts: result.parts,
  }
}
