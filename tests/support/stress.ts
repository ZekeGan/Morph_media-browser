// Interactive stress-test environment launcher (R-604):
//   pnpm stress [--fresh] [--build-only]
// Creates an isolated workspace under .test-output/stress-env (never touches real collections or AppData),
// pre-scans three heavy projects (360 music albums, 240 games across all supported engines, and a 500-image
// gallery + 240-page manga + 400-image multi-volume artbook), and opens M:orph visibly for manual tuning.
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'

import { Library } from '../../electron/library'
import { withoutFlush } from './app'
import { cover } from './demo-data'

const ROOT = path.resolve('.test-output', 'stress-env')
const LOCAL = path.join(ROOT, 'local')
const MEDIA = path.join(ROOT, 'media')
const STAMP = path.join(ROOT, 'ready.json')
const STRESS_VERSION = 1

const MUSIC_COUNT = 360
const GAME_COUNT = 240
const GALLERY_IMAGES = 500
const MANGA_PAGES = 240
const ARTBOOK_VOLUMES = 10
const ARTBOOK_PER_VOLUME = 40

// Minimal valid 0.1s 8kHz 8-bit mono silent WAV so audio tracks are playable without bloating disk.
function silentWav(): Buffer {
  const samples = 800
  const buf = Buffer.alloc(44 + samples)
  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(36 + samples, 4)
  buf.write('WAVEfmt ', 8, 'ascii')
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(8000, 24)
  buf.writeUInt32LE(8000, 28)
  buf.writeUInt16LE(1, 32)
  buf.writeUInt16LE(8, 34)
  buf.write('data', 36, 'ascii')
  buf.writeUInt32LE(samples, 40)
  buf.fill(0x80, 44)
  return buf
}

type EngineSpec = {
  label: string
  files: Record<string, string | Buffer>
}

// Covers all major game engine signatures supported in electron/game-detection.ts.
const ENGINE_SPECS: EngineSpec[] = [
  {
    label: 'Unity',
    files: { 'Game.exe': 'x', 'UnityPlayer.dll': 'x', 'Game_Data/app.info': 'Studio\nGame\n' },
  },
  { label: 'Godot', files: { 'Game.exe': 'x', 'Game.pck': 'GDPC' } },
  {
    label: 'Unreal',
    files: {
      'Game.exe': 'x',
      'Binaries/Win64/Game-Win64-Shipping.exe': 'x',
      'Content/Paks/Game-Windows.pak': 'x',
    },
  },
  {
    label: 'RPG Maker MZ',
    files: { 'Game.exe': 'x', 'js/rmmz_core.js': 'x', 'data/System.json': '{}' },
  },
  {
    label: 'RPG Maker MV',
    files: { 'Game.exe': 'x', 'www/js/rpg_core.js': 'x', 'www/data/System.json': '{}' },
  },
  { label: 'RPG Maker XP-Ace', files: { 'Game.exe': 'x', 'Game.rgss3a': 'RGSSAD' } },
  { label: 'RPG Maker 2000', files: { 'RPG_RT.exe': 'x', 'RPG_RT.ldb': 'x', 'RPG_RT.lmt': 'x' } },
  {
    label: 'TyranoScript',
    files: {
      'Game.exe': 'x',
      'index.html': '<html/>',
      'tyrano/tyrano.js': 'x',
      'data/scenario/first.ks': 'x',
    },
  },
  { label: 'RenPy', files: { 'Game.exe': 'x', 'renpy/init.py': 'x', 'game/script.rpyc': 'x' } },
  { label: 'WOLF RPG', files: { 'Game.exe': 'x', 'Data.wolf': 'x' } },
  { label: 'GameMaker', files: { 'Game.exe': 'x', 'data.win': 'FORM' } },
  { label: 'Defold', files: { 'Game.exe': 'x', 'game.arcd': 'x', 'game.arci': 'x' } },
  { label: 'LOVE', files: { 'Game.exe': 'x', 'love.dll': 'x', 'lua51.dll': 'x' } },
  { label: 'Cocos', files: { 'Game.exe': 'x', 'cocos2d.dll': 'x', 'resources/scene.json': '{}' } },
  { label: 'CRYENGINE', files: { 'Game.exe': 'x', 'CrySystem.dll': 'x' } },
  { label: 'AGS', files: { 'Game.exe': 'x', 'acsetup.cfg': '[misc]\n' } },
  { label: 'MonoGame', files: { 'Game.exe': 'x', 'MonoGame.Framework.dll': 'x' } },
  { label: 'Source', files: { 'hl2.exe': 'x', 'bin/engine.dll': 'x', 'bin/tier0.dll': 'x' } },
  { label: 'Source 2', files: { 'Game.exe': 'x', 'engine2.dll': 'x' } },
  { label: 'Adobe AIR', files: { 'Game.exe': 'x', 'META-INF/AIR/application.xml': '<app/>' } },
  { label: 'DOSBox', files: { 'dosbox.exe': 'x', 'dosbox.conf': '[autoexec]\n' } },
  { label: 'PC-98', files: { 'np21x64.exe': 'x', 'disk1.hdi': 'x' } },
  { label: 'Construct', files: { 'Game.exe': 'x', 'www/c2runtime.js': 'x' } },
  { label: 'KiriKiri', files: { 'Game.exe': 'x', 'data.xp3': 'XP3' } },
  { label: 'Artemis', files: { 'Game.exe': 'x', 'root.pfs': 'pf8' } },
  { label: 'AI6WIN', files: { 'AI6WIN.exe': 'x', 'data.arc': 'x' } },
  { label: 'BGI', files: { 'BGI.exe': 'x', 'data01000.arc': 'x' } },
  { label: 'ONScripter', files: { 'onscripter.exe': 'x', 'arc.nsa': 'x' } },
  { label: 'RealLive', files: { 'RealLive.exe': 'x', 'GAMEEXE.INI': 'x', 'SEEN.TXT': 'x' } },
  {
    label: 'SiglusEngine',
    files: { 'SiglusEngine.exe': 'x', 'Scene.pck': 'x', 'Gameexe.dat': 'x' },
  },
  { label: 'YU-RIS', files: { 'Game.exe': 'x', 'pac/ysbin.ypf': 'x', 'ysbin.ypf': 'YPF' } },
  { label: 'Nitroplus NPA', files: { 'Game.exe': 'x', 'cg.npa': 'NPA', 'bgm.npa': 'NPA' } },
  {
    label: 'CatSystem2',
    files: { 'Game.exe': 'x', 'cs2conf.dll': 'x', 'scene.int': 'x', 'image.int': 'x' },
  },
  {
    label: 'SoftPal',
    files: { 'Game.exe': 'x', 'Pal.dll': 'x', 'script.pac': 'x', 'cg.pac': 'x' },
  },
  { label: 'Circus', files: { 'Game.exe': 'x', 'AdvData/GRP/bg01.crx': 'CRXG' } },
  { label: 'LiveMaker', files: { 'Game.exe': 'x', 'live.dll': 'x' } },
  { label: 'RPG Bakin', files: { 'Game.exe': 'x', 'data/data.rbpack': 'x' } },
  { label: 'SMILE GAME BUILDER', files: { 'Game.exe': 'x', 'data.sgbpack': 'x' } },
  {
    label: 'Liar-soft',
    files: { 'Game.exe': 'x', 'scr.xfl': 'x', 'grps.xfl': 'x', 'bgm.xfl': 'x' },
  },
  { label: 'Nitroplus NPK', files: { 'Game.exe': 'x', 'a.npk': 'x', 'b.npk': 'x', 'c.npk': 'x' } },
  { label: 'LucaSystem', files: { 'Game.exe': 'x', 'files/SCRIPT.PAK': 'x', 'files/CG.PAK': 'x' } },
  { label: 'SRPG Studio', files: { 'Game.exe': 'x', 'data.dts': 'x' } },
  { label: 'HSP', files: { 'Game.exe': 'x', 'data.dpm': 'DPMX0000' } },
  { label: 'Flash', files: { 'Game.exe': 'x', 'movie.swf': 'FWS' } },
  { label: 'QLIE', files: { 'Game.exe': 'x', 'GameData/data0.pack': 'x' } },
  { label: 'Malie', files: { 'malie.exe': 'x', 'data.lib': 'LIBP' } },
  { label: 'Entis GLS', files: { 'Game.exe': 'x', 'data.noa': 'Entis\x1a00' } },
  { label: 'Escude', files: { 'Game.exe': 'x', 'data.bin': 'ESC-ARC2' } },
  { label: 'ExHIBIT', files: { 'Game.exe': 'x', 'resident.dll': 'x' } },
  { label: 'Light.vn', files: { 'Game.exe': 'x', 'data.vndat': 'x' } },
  { label: 'Majiro', files: { 'Game.exe': 'x', 'scenario.arc': 'MajiroArcV3.000' } },
  { label: 'FVP', files: { 'Game.exe': 'x', 'game.hcb': 'x' } },
  { label: 'Java', files: { 'Game.exe': 'x', 'game.jar': 'PK' } },
  { label: 'Steam Candidate', files: { 'Game.exe': 'x', 'steam_api64.dll': 'x' } },
]

async function writeTree(base: string, files: Record<string, string | Buffer>) {
  await fs.mkdir(base, { recursive: true })
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(base, rel)
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.writeFile(target, content)
  }
}

async function runPool<T>(items: T[], limit: number, work: (item: T) => Promise<void>) {
  let cursor = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (cursor < items.length) {
        const index = cursor++
        await work(items[index])
      }
    })
  )
}

async function isReady() {
  try {
    const raw = JSON.parse(await fs.readFile(STAMP, 'utf8')) as { version?: number }
    return raw.version === STRESS_VERSION
  } catch {
    return false
  }
}

async function buildEnvironment() {
  const started = Date.now()
  console.log(`Generating stress environment in ${ROOT} ...`)
  await fs.rm(ROOT, { recursive: true, force: true })
  await fs.mkdir(LOCAL, { recursive: true })

  // Pre-generate a pool of distinct PNG covers & gallery pictures in memory so disk writes stay fast.
  const coverPool = Array.from({ length: 18 }, (_, i) => cover(i + 1, 240, 320))
  const galleryPool = Array.from({ length: 18 }, (_, i) => cover(i + 20, 360, 240))
  const wav = silentWav()

  // 1. Pure Music project (360 albums)
  const musicRoot = path.join(MEDIA, 'music-library')
  const artists = [
    'Aurora Sound',
    'Blue Harbor',
    'Crimson Echo',
    'Dusk Quartet',
    'Glass Harbor',
    'Midnight Tape',
    'Paper Lantern',
    'Silver Transit',
    'Velvet Orbit',
    'Winter FM',
    'Neon Arcade',
    'Solar Drift',
  ]
  const musicIndices = Array.from({ length: MUSIC_COUNT }, (_, i) => i)
  await runPool(musicIndices, 24, async (i) => {
    const num = String(i + 1).padStart(3, '0')
    const artist = artists[i % artists.length]
    const dir = path.join(musicRoot, `${num} · ${artist} - Album ${num}`)
    const tracks = 3 + (i % 3)
    const files: Record<string, string | Buffer> = {
      'cover.png': coverPool[i % coverPool.length],
    }
    for (let t = 1; t <= tracks; t++) {
      files[`${String(t).padStart(2, '0')} - Track ${t}.wav`] = wav
    }
    if (i % 4 === 0) files['01 - Track 1.lrc'] = '[00:00.00]Instrumental\n'
    await writeTree(dir, files)
  })

  // 2. Pure Game project (240 games cycling through every supported engine)
  const gameRoot = path.join(MEDIA, 'game-library')
  const gameIndices = Array.from({ length: GAME_COUNT }, (_, i) => i)
  await runPool(gameIndices, 24, async (i) => {
    const spec = ENGINE_SPECS[i % ENGINE_SPECS.length]
    const num = String(i + 1).padStart(3, '0')
    const dir = path.join(gameRoot, `${num} · [${spec.label}] Chronicle ${num}`)
    await writeTree(dir, {
      'cover.png': coverPool[(i + 5) % coverPool.length],
      ...spec.files,
    })
  })

  // 3. Heavy Gallery & Manga project (500-image single gallery + 240-page manga + 10x40 multi-volume artbook)
  const galleryRoot = path.join(MEDIA, 'gallery-library')
  const megaGallery = path.join(galleryRoot, `01 · 超大型畫廊（${GALLERY_IMAGES} 張圖片）`)
  await fs.mkdir(megaGallery, { recursive: true })
  await runPool(
    Array.from({ length: GALLERY_IMAGES }, (_, i) => i),
    32,
    async (i) => {
      const name = `photo_${String(i + 1).padStart(4, '0')}.png`
      await fs.writeFile(path.join(megaGallery, name), galleryPool[i % galleryPool.length])
    }
  )

  const longManga = path.join(galleryRoot, `02 · 長篇漫畫（${MANGA_PAGES} 頁）`)
  await fs.mkdir(longManga, { recursive: true })
  await runPool(
    Array.from({ length: MANGA_PAGES }, (_, i) => i),
    32,
    async (i) => {
      const name = `${String(i + 1).padStart(3, '0')}.png`
      await fs.writeFile(path.join(longManga, name), coverPool[i % coverPool.length])
    }
  )

  const multiVolRoot = path.join(
    galleryRoot,
    `03 · 多分集畫集（${ARTBOOK_VOLUMES} 卷 × ${ARTBOOK_PER_VOLUME} 張）`
  )
  await runPool(
    Array.from({ length: ARTBOOK_VOLUMES }, (_, v) => v),
    8,
    async (v) => {
      const volDir = path.join(multiVolRoot, `Vol.${String(v + 1).padStart(2, '0')}`)
      await fs.mkdir(volDir, { recursive: true })
      for (let p = 0; p < ARTBOOK_PER_VOLUME; p++) {
        await fs.writeFile(
          path.join(volDir, `${String(p + 1).padStart(3, '0')}.png`),
          galleryPool[(v * 7 + p) % galleryPool.length]
        )
      }
    }
  )

  console.log('Scanning and indexing projects into isolated userData ...')
  const library = new Library(LOCAL, undefined, false)
  await library.init()
  await withoutFlush(async () => {
    await library.create(musicRoot, {
      name: `壓測 · 音樂庫（${MUSIC_COUNT} 張）`,
      scanAll: true,
      depth: { mode: 'through', level: 1 },
    })
    await library.create(gameRoot, {
      name: `壓測 · 遊戲庫（${GAME_COUNT} 款／${ENGINE_SPECS.length} 引擎）`,
      scanAll: true,
      depth: { mode: 'through', level: 1 },
    })
    await library.create(galleryRoot, {
      name: `壓測 · 大型畫廊（${GALLERY_IMAGES} 張＋漫畫）`,
      scanAll: true,
      depth: { mode: 'through', level: 2 },
    })
  })

  await fs.writeFile(
    STAMP,
    JSON.stringify(
      {
        version: STRESS_VERSION,
        createdAt: new Date().toISOString(),
        counts: {
          musicAlbums: MUSIC_COUNT,
          games: GAME_COUNT,
          gameEngines: ENGINE_SPECS.length,
          galleryImages: GALLERY_IMAGES,
          mangaPages: MANGA_PAGES,
          artbookImages: ARTBOOK_VOLUMES * ARTBOOK_PER_VOLUME,
        },
      },
      null,
      2
    )
  )
  const seconds = ((Date.now() - started) / 1000).toFixed(1)
  console.log(
    `Ready in ${seconds}s: ${MUSIC_COUNT} music albums, ${GAME_COUNT} games (${ENGINE_SPECS.length} engines), ${GALLERY_IMAGES}-image gallery + ${MANGA_PAGES}-page manga + ${ARTBOOK_VOLUMES * ARTBOOK_PER_VOLUME}-image artbook.`
  )
}

async function ensureBuilt() {
  try {
    await fs.access(path.resolve('out/main/main.js'))
  } catch {
    throw new Error('Built app not found (out/main/main.js). Run `pnpm build` first.')
  }
}

async function launch() {
  await ensureBuilt()
  const electronPath = path.resolve(
    'node_modules/.bin',
    process.platform === 'win32' ? 'electron.cmd' : 'electron'
  )
  const env: Record<string, string> = Object.fromEntries(
    Object.entries({
      ...process.env,
      MEDIA_VIEWER_TEST_DATA: LOCAL,
      MEDIA_VIEWER_TEST_INTERACTIVE: '1',
    }).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
  )
  delete env.ELECTRON_RUN_AS_NODE
  console.log(`Launching M:orph with isolated userData: ${LOCAL}`)
  const child = spawn(electronPath, ['.'], {
    env,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  })
  await new Promise<void>((resolve, reject) => {
    child.on('error', reject)
    child.on('exit', () => resolve())
  })
}

async function main() {
  const args = new Set(process.argv.slice(2))
  const fresh = args.has('--fresh')
  const buildOnly = args.has('--build-only')
  if (fresh || !(await isReady())) {
    await buildEnvironment()
  } else {
    console.log(`Reusing existing stress environment in ${ROOT} (pass --fresh to rebuild).`)
  }
  if (!buildOnly) {
    await launch()
  }
  process.exit(0)
}

await main()
