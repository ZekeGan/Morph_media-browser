// Writes src/shared/requests.ts from the request types in src-tauri/core/src/requests.rs (R-686). `pnpm test:rust` fails
// while the two differ.
import { spawnSync } from 'node:child_process'

const run = spawnSync(
  'cargo',
  [
    ...['test', '--locked', '--manifest-path', 'src-tauri/Cargo.toml', '-p', 'morph-core', '--lib'],
    'requests::tests::the_windows_types_are_made_from_this_file',
  ],
  { stdio: 'inherit', env: { ...process.env, MORPH_WRITE_TYPES: '1' } }
)
process.exit(run.status ?? 1)
