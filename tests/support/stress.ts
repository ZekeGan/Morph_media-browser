// Interactive stress-test environment launcher (R-604):
//   pnpm stress [--fresh] [--build-only]
// Creates an isolated workspace under .test-output/stress-env (never touches real collections or AppData),
// pre-scans six worst-case projects covering every major subsystem, and opens M:orph visibly for manual tuning:
//   1. Pure Music (360 albums)
//   2. Pure Games (240 games cycling all 54 supported engine signatures)
//   3. Heavy Gallery (500-image gallery, 240-page manga, 10x40 multi-volume artbook, 30x 800x4000 webtoon,
//      4K/ultra-wide/corrupt images, and a 200-page CBZ archive)
//   4. Mixed Multi-Kind Deep Tree (5-6 levels, nested sub-works, 15 custom fields, 60+ tags, long text,
//      multi-layout rules for testing R-603, TreeView, Table sort, Ctrl+K search, and backup/delete)
//   5. Giant Single Folder (3,500 mixed files) + Long Novel (200 chapters, ~2MB TXT)
//   6. Anomalies & Edge Cases (duplicate IDs, corrupt records with .bak, stopped folders, game candidates,
//      empty folders, and ultra-long paths for testing ProblemsDialog)
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'

import { editLayoutRules } from '../../src/shared/layoutRules'
import { cardPresets } from '../../src/shared/layouts'

import { folderFile, readFolder, saveFolder } from '../../src/backend/files'
import { Library } from '../../src/backend/library'
import { withoutFlush } from './app'
import { zipFixture } from './archive-fixture'
import { cover } from './demo-data'

const STRESS_VERSION = 2
const ROOT = path.resolve('.test-output', `stress-env-v${STRESS_VERSION}`)
const LOCAL = path.join(ROOT, 'local')
const MEDIA = path.join(ROOT, 'media')
const STAMP = path.join(ROOT, 'ready.json')

const MUSIC_COUNT = 360
const GAME_COUNT = 240
const GALLERY_IMAGES = 500
const MANGA_PAGES = 240
const ARTBOOK_VOLUMES = 10
const ARTBOOK_PER_VOLUME = 40
const WEBTOON_STRIPS = 30
const CBZ_PAGES = 200
const GIANT_FILES = 3500
const NOVEL_CHAPTERS = 200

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

// Covers all major game engine signatures supported in src/backend/game-detection.ts.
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
  {
    label: 'Cocos',
    files: { 'Game.exe': 'x', 'cocos2d.dll': 'x', 'resources/scene.json': '{}' },
  },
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
  {
    label: 'Nitroplus NPK',
    files: { 'Game.exe': 'x', 'a.npk': 'x', 'b.npk': 'x', 'c.npk': 'x' },
  },
  {
    label: 'LucaSystem',
    files: { 'Game.exe': 'x', 'files/SCRIPT.PAK': 'x', 'files/CG.PAK': 'x' },
  },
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

const STRESS_TAGS = Array.from({ length: 64 }, (_, i) => {
  const pool = [
    '奇幻',
    '科幻',
    '推理',
    '日常',
    '劇情',
    '動作',
    '像素',
    '原聲帶',
    '全彩',
    '長篇',
    '短篇',
    '治癒',
    '懸疑',
    '復古',
    '精選',
    '待整理',
  ]
  return `${pool[i % pool.length]}-${String(Math.floor(i / pool.length) + 1)}`
})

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

function buildLongNovel(chapters: number): string {
  const para =
    '雨點沿著舊車站的鐵皮屋簷滑落，昏黃的月台燈在積水裡拉出長長的倒影。遠處傳來列車進站的悶響，風把未寄出的信紙吹過空蕩蕩的長椅，每一頁都寫滿了旅途中的細節、人物的對話與未解的謎團。'
  const block = Array.from({ length: 18 }, (_, i) => `　　（段落 ${i + 1}）${para}`).join('\n\n')
  const parts: string[] = ['《長途夜車紀事 · 壓力測試長篇小說》\n\n']
  for (let c = 1; c <= chapters; c++) {
    parts.push(`第${String(c).padStart(3, '0')}章 夜行線與第 ${c} 個停靠站\n\n${block}\n\n`)
  }
  return parts.join('')
}

async function buildEnvironment() {
  const started = Date.now()
  console.log(`Generating stress environment v${STRESS_VERSION} in ${ROOT} ...`)
  try {
    await fs.rm(ROOT, { recursive: true, force: true })
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EBUSY' || code === 'EPERM') {
      throw new Error('壓測環境檔案正被使用中，請先關閉已開啟的壓測視窗後再執行 --fresh。')
    }
    throw error
  }
  await fs.mkdir(LOCAL, { recursive: true })

  // Pre-generate pools of distinct PNGs in memory so disk writes stay fast.
  const coverPool = Array.from({ length: 18 }, (_, i) => cover(i + 1, 240, 320))
  const galleryPool = Array.from({ length: 18 }, (_, i) => cover(i + 20, 360, 240))
  const webtoonPool = Array.from({ length: 4 }, (_, i) => cover(i + 40, 800, 4000))
  const uhdPool = Array.from({ length: 3 }, (_, i) => cover(i + 50, 3840, 2160))
  const panoPool = Array.from({ length: 3 }, (_, i) => cover(i + 60, 3600, 480))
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
  await runPool(
    Array.from({ length: MUSIC_COUNT }, (_, i) => i),
    24,
    async (i) => {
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
    }
  )

  // 2. Pure Game project (240 games cycling through every supported engine)
  const gameRoot = path.join(MEDIA, 'game-library')
  await runPool(
    Array.from({ length: GAME_COUNT }, (_, i) => i),
    24,
    async (i) => {
      const spec = ENGINE_SPECS[i % ENGINE_SPECS.length]
      const num = String(i + 1).padStart(3, '0')
      const dir = path.join(gameRoot, `${num} · [${spec.label}] Chronicle ${num}`)
      await writeTree(dir, {
        'cover.png': coverPool[(i + 5) % coverPool.length],
        ...spec.files,
      })
    }
  )

  // 3. Heavy Gallery & Extreme Images & CBZ project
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

  const webtoonDir = path.join(galleryRoot, `04 · 條漫長圖（${WEBTOON_STRIPS} 張 800×4000）`)
  await fs.mkdir(webtoonDir, { recursive: true })
  await runPool(
    Array.from({ length: WEBTOON_STRIPS }, (_, i) => i),
    16,
    async (i) => {
      await fs.writeFile(
        path.join(webtoonDir, `${String(i + 1).padStart(3, '0')}.png`),
        webtoonPool[i % webtoonPool.length]
      )
    }
  )

  const extremeDir = path.join(galleryRoot, '05 · 4K 與極端比例＋壞圖')
  await fs.mkdir(extremeDir, { recursive: true })
  for (let i = 0; i < 12; i++) {
    await fs.writeFile(
      path.join(extremeDir, `uhd_4k_${String(i + 1).padStart(2, '0')}.png`),
      uhdPool[i % uhdPool.length]
    )
  }
  for (let i = 0; i < 6; i++) {
    await fs.writeFile(
      path.join(extremeDir, `panorama_${String(i + 1).padStart(2, '0')}.png`),
      panoPool[i % panoPool.length]
    )
  }
  await fs.writeFile(path.join(extremeDir, 'z_corrupt_empty_01.png'), Buffer.alloc(0))
  await fs.writeFile(path.join(extremeDir, 'z_corrupt_header_02.png'), Buffer.from('not-a-png'))
  await fs.writeFile(path.join(extremeDir, 'z_corrupt_trunc_03.png'), coverPool[0].subarray(0, 24))
  await fs.writeFile(path.join(extremeDir, 'z_corrupt_empty_04.jpg'), Buffer.alloc(0))

  const cbzDir = path.join(galleryRoot, `06 · 壓縮檔漫畫（${CBZ_PAGES} 頁 CBZ）`)
  await fs.mkdir(cbzDir, { recursive: true })
  const cbzBytes = zipFixture(
    Array.from({ length: CBZ_PAGES }, (_, i) => ({
      name: `${String(i + 1).padStart(3, '0')}.png`,
      bytes: coverPool[i % coverPool.length],
      method: 0,
    }))
  )
  await fs.writeFile(path.join(cbzDir, 'comic_200p.cbz'), cbzBytes)

  // 4. Mixed Multi-Kind Deep Tree (5-6 levels, nested sub-works, 15 custom fields, 64 tags, multi-layout rules)
  const mixedRoot = path.join(MEDIA, 'mixed-deep-tree')
  const years = ['2022 歸檔', '2023 歸檔', '2024 歸檔', '2025 歸檔']
  const creators = [
    '星野工作室 (Hoshino Studio)',
    '北極星社團 · Polaris Circle ★',
    '月光製作委員會 [Moonlight]',
    '深海藍圖 / DeepBlue',
  ]
  const mixedTasks: (() => Promise<void>)[] = []
  let mixedIdx = 0
  for (const year of years) {
    for (const creator of creators) {
      for (let series = 1; series <= 3; series++) {
        const base = path.join(
          mixedRoot,
          year,
          creator,
          `系列 ${String(series).padStart(2, '0')} · 長名稱分類測試用資料夾`
        )
        const id = mixedIdx++
        const kindSlot = id % 5
        if (kindSlot === 0) {
          // Game work + nested soundtrack sub-work
          const spec = ENGINE_SPECS[id % 10]
          const dir = path.join(base, `遊戲作品 ${String(id + 1).padStart(3, '0')} [${spec.label}]`)
          mixedTasks.push(async () => {
            await writeTree(dir, {
              'cover.png': coverPool[id % coverPool.length],
              ...spec.files,
            })
            await writeTree(path.join(dir, '特典原聲帶 OST'), {
              'cover.png': coverPool[(id + 3) % coverPool.length],
              '01 - Main Theme.wav': wav,
              '02 - Ending.wav': wav,
            })
          })
        } else if (kindSlot === 1) {
          // Music work
          const dir = path.join(base, `音樂專輯 ${String(id + 1).padStart(3, '0')} ♪ Acoustic`)
          mixedTasks.push(() =>
            writeTree(dir, {
              'cover.png': coverPool[id % coverPool.length],
              '01 - Opening.wav': wav,
              '02 - Interlude.wav': wav,
              '03 - Finale.wav': wav,
            })
          )
        } else if (kindSlot === 2) {
          // Manga work
          const dir = path.join(base, `漫畫單行本 ${String(id + 1).padStart(3, '0')} · 全彩特裝版`)
          mixedTasks.push(() =>
            writeTree(dir, {
              '001.png': coverPool[id % coverPool.length],
              '002.png': coverPool[(id + 1) % coverPool.length],
              '003.png': coverPool[(id + 2) % coverPool.length],
              '004.png': coverPool[(id + 3) % coverPool.length],
            })
          )
        } else if (kindSlot === 3) {
          // Novel work
          const dir = path.join(base, `輕小說 ${String(id + 1).padStart(3, '0')} — 卷末番外`)
          mixedTasks.push(() =>
            writeTree(dir, {
              'cover.png': coverPool[id % coverPool.length],
              'story.txt': `第一章 序幕\n\n這是壓力測試用的小說內容（作品 #${id + 1}）。\n`,
            })
          )
        } else {
          // General folder with docs & sub-folder (6 levels deep)
          const dir = path.join(
            base,
            `企劃資料夾 ${String(id + 1).padStart(3, '0')}`,
            '子資料夾 · 設計筆記與參考圖'
          )
          mixedTasks.push(() =>
            writeTree(dir, {
              'readme.md': `# 筆記 ${id + 1}\n\n用於測試深層麵包屑與一般資料夾版面規則。\n`,
              'ref_01.png': galleryPool[id % galleryPool.length],
            })
          )
        }
      }
    }
  }
  await runPool(mixedTasks, 24, (task) => task())

  // 5. Giant Single Folder (3,500 files) + Long Novel (200 chapters, ~2MB TXT)
  const giantRoot = path.join(MEDIA, 'giant-files-library')
  const giantDir = path.join(giantRoot, `01 · 巨型混合資料夾（${GIANT_FILES} 檔）`)
  await fs.mkdir(giantDir, { recursive: true })
  const smallTxt = Buffer.from('Stress test note file.\n')
  const smallMd = Buffer.from('# Stress Test\n\nMarkdown sample.\n')
  const smallJson = Buffer.from('{"stress":true}\n')
  await runPool(
    Array.from({ length: GIANT_FILES }, (_, i) => i),
    48,
    async (i) => {
      const n = String(i + 1).padStart(4, '0')
      const mod = i % 5
      if (mod === 0) {
        await fs.writeFile(path.join(giantDir, `img_${n}.png`), coverPool[i % coverPool.length])
      } else if (mod === 1) {
        await fs.writeFile(path.join(giantDir, `audio_${n}.wav`), wav)
      } else if (mod === 2) {
        await fs.writeFile(path.join(giantDir, `doc_${n}.txt`), smallTxt)
      } else if (mod === 3) {
        await fs.writeFile(path.join(giantDir, `note_${n}.md`), smallMd)
      } else {
        await fs.writeFile(path.join(giantDir, `meta_${n}.json`), smallJson)
      }
    }
  )

  const novelDir = path.join(giantRoot, `02 · 長篇小說（${NOVEL_CHAPTERS} 章 · 2MB TXT）`)
  await fs.mkdir(novelDir, { recursive: true })
  await fs.writeFile(path.join(novelDir, 'cover.png'), coverPool[2])
  await fs.writeFile(path.join(novelDir, 'night_train_200ch.txt'), buildLongNovel(NOVEL_CHAPTERS))

  // 6. Anomalies & Edge Cases project (for ProblemsDialog)
  const anomalyRoot = path.join(MEDIA, 'anomalies-library')
  const dupPairs: [string, string][] = []
  for (let i = 1; i <= 8; i++) {
    const a = path.join(anomalyRoot, `01 · 重複ID原件 ${String(i).padStart(2, '0')}`)
    const b = path.join(anomalyRoot, `01 · 重複ID複本 ${String(i).padStart(2, '0')}`)
    await writeTree(a, { '01.png': coverPool[i % coverPool.length] })
    await writeTree(b, { '01.png': coverPool[i % coverPool.length] })
    dupPairs.push([a, b])
  }
  const corruptDirs: string[] = []
  for (let i = 1; i <= 6; i++) {
    const dir = path.join(anomalyRoot, `02 · 損壞記錄（可恢復） ${String(i).padStart(2, '0')}`)
    await writeTree(dir, { '01.png': coverPool[(i + 4) % coverPool.length] })
    corruptDirs.push(dir)
  }
  for (let i = 1; i <= 6; i++) {
    const dir = path.join(anomalyRoot, `03 · 已停止記錄 ${String(i).padStart(2, '0')}`)
    await writeTree(dir, { '01.png': coverPool[(i + 8) % coverPool.length] })
  }
  for (let i = 1; i <= 4; i++) {
    await writeTree(path.join(anomalyRoot, `04 · 待確認 Steam 遊戲 ${i}`), {
      'Game.exe': 'x',
      'steam_api64.dll': 'x',
    })
    await writeTree(path.join(anomalyRoot, `04 · 待確認包裝程式 ${i}`), {
      'App.exe': 'x',
      'resources/app.asar': 'ASAR',
    })
    await writeTree(path.join(anomalyRoot, `04 · 待確認 PixelGameMaker ${i}`), {
      'Player.exe': 'x',
      'Resources/data.bin': 'x',
    })
  }
  for (let i = 1; i <= 4; i++) {
    await fs.mkdir(path.join(anomalyRoot, `05 · 空資料夾 ${i}`), { recursive: true })
  }
  await writeTree(
    path.join(
      anomalyRoot,
      '06 · 超長路徑測試資料夾_ABCDEFGHIJKLMNOPQRSTUVWXYZ_0123456789',
      '第二層超長名稱資料夾_極端路徑長度驗證用_0123456789',
      '第三層末梢作品資料夾_確認麵包屑與檔案路徑截斷正常'
    ),
    { '01.png': coverPool[0] }
  )

  console.log('Scanning and indexing all 6 stress projects into isolated userData ...')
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
      name: `壓測 · 大型畫廊（${GALLERY_IMAGES} 張＋條漫＋4K＋CBZ）`,
      scanAll: true,
      depth: { mode: 'through', level: 2 },
    })
    await library.create(mixedRoot, {
      name: '壓測 · 混合多類型深層樹（多欄位）',
      scanAll: true,
      depth: { mode: 'through', level: 6 },
    })
    await library.create(giantRoot, {
      name: `壓測 · 巨型單資料夾（${GIANT_FILES} 檔＋長篇小說）`,
      scanAll: true,
      depth: { mode: 'through', level: 1 },
    })
    await library.create(anomalyRoot, {
      name: '壓測 · 異常與邊界問題集',
      scanAll: true,
      depth: { mode: 'through', level: 3 },
    })

    // Seed 15 custom fields + 3 card presets + kind layout rules on the Mixed Deep Tree project.
    const mixedProject = library.state.projects.find(
      (p) => p.project?.name === '壓測 · 混合多類型深層樹（多欄位）'
    )?.project
    if (!mixedProject) throw new Error('Failed to locate created mixed stress project.')
    const fields = [
      { attributeId: 'f_rating', alias: '評分', type: 'number' },
      {
        attributeId: 'f_status',
        alias: '狀態',
        type: 'enum',
        options: ['進行中', '已完成', '想看', '暫停', '封存'],
        optionColors: {
          進行中: '#228be6',
          已完成: '#40c057',
          想看: '#fab005',
          暫停: '#fd7e14',
          封存: '#868e96',
        },
      },
      { attributeId: 'f_tags', alias: '標籤', type: 'tags' },
      { attributeId: 'f_release', alias: '發售日', type: 'date-only' },
      { attributeId: 'f_author', alias: '作者', type: 'string' },
      { attributeId: 'f_circle', alias: '社團', type: 'string' },
      { attributeId: 'f_series', alias: '系列', type: 'string' },
      {
        attributeId: 'f_lang',
        alias: '語言',
        type: 'enum',
        options: ['繁體中文', '日文', '英文', '雙語'],
      },
      { attributeId: 'f_length', alias: '時長／頁數', type: 'number' },
      { attributeId: 'f_fav', alias: '精選收藏', type: 'boolean', trueLabel: '★', falseLabel: '—' },
      { attributeId: 'f_url', alias: '官網連結', type: 'url' },
      { attributeId: 'f_code', alias: '編號', type: 'string' },
      { attributeId: 'f_ver', alias: '版本', type: 'string' },
      { attributeId: 'f_note', alias: '備註', type: 'string' },
      { attributeId: 'f_synopsis', alias: '長簡介', type: 'string' },
    ]
    const basePresets = cardPresets(mixedProject)
    const defaultPreset = basePresets[0]
    const baseStyle = structuredClone(defaultPreset.cells[0].style)
    const gamePresetId = 'stress-game-layout'
    const musicPresetId = 'stress-music-layout'
    const gamePreset = {
      id: gamePresetId,
      name: '遊戲版面',
      cells: [
        {
          cellId: 'g_img',
          kind: 'image' as const,
          grid: { x: 0, y: 0, w: 12, h: 6 },
          imageCover: true,
          style: structuredClone(baseStyle),
        },
        {
          cellId: 'g_name',
          kind: 'name' as const,
          grid: { x: 0, y: 6, w: 12, h: 1 },
          style: structuredClone(baseStyle),
        },
        {
          cellId: 'g_status',
          kind: 'field-enum' as const,
          attributeId: 'f_status',
          grid: { x: 0, y: 7, w: 6, h: 1 },
          style: structuredClone(baseStyle),
        },
        {
          cellId: 'g_rating',
          kind: 'field-number' as const,
          attributeId: 'f_rating',
          grid: { x: 6, y: 7, w: 6, h: 1 },
          style: structuredClone(baseStyle),
        },
        {
          cellId: 'g_tags',
          kind: 'field-tags' as const,
          attributeId: 'f_tags',
          grid: { x: 0, y: 8, w: 12, h: 1 },
          style: structuredClone(baseStyle),
        },
      ],
    }
    const musicPreset = {
      id: musicPresetId,
      name: '音樂版面',
      cells: [
        {
          cellId: 'm_img',
          kind: 'image' as const,
          grid: { x: 0, y: 0, w: 12, h: 5 },
          imageCover: true,
          style: structuredClone(baseStyle),
        },
        {
          cellId: 'm_name',
          kind: 'name' as const,
          grid: { x: 0, y: 5, w: 12, h: 1 },
          style: structuredClone(baseStyle),
        },
        {
          cellId: 'm_author',
          kind: 'field-text' as const,
          attributeId: 'f_author',
          grid: { x: 0, y: 6, w: 8, h: 1 },
          style: structuredClone(baseStyle),
        },
        {
          cellId: 'm_play',
          kind: 'album-play' as const,
          grid: { x: 8, y: 6, w: 4, h: 1 },
          style: structuredClone(baseStyle),
        },
      ],
    }
    let nextMixed = {
      ...mixedProject,
      fieldBindings: fields,
      layoutPresets: [defaultPreset, gamePreset, musicPreset],
      activeLayoutId: defaultPreset.id,
      cells: defaultPreset.cells,
    }
    nextMixed = editLayoutRules(nextMixed, (rules) => {
      rules.card.types = { game: gamePresetId, music: musicPresetId }
    })
    await library.saveProject(nextMixed)

    // Populate all 15 typed field values directly on mixed project folders (then scan once at the end).
    const mixedRows = library.state.rows.filter(
      (r) => r.projectId === mixedProject.projectId && r.depth > 1 && r.record && !r.readonly
    )
    const statuses = ['進行中', '已完成', '想看', '暫停', '封存']
    const langs = ['繁體中文', '日文', '英文', '雙語']
    await runPool(
      mixedRows.map((row, i) => ({ row, i })),
      16,
      async ({ row, i }) => {
        if (!row.record) return
        const record = await readFolder(row.path)
        const tags = [
          STRESS_TAGS[i % STRESS_TAGS.length],
          STRESS_TAGS[(i * 3 + 7) % STRESS_TAGS.length],
          STRESS_TAGS[(i * 5 + 13) % STRESS_TAGS.length],
          STRESS_TAGS[(i * 7 + 19) % STRESS_TAGS.length],
        ]
        const attrs = [
          ...(i % 9 === 0
            ? []
            : [
                {
                  attributeId: 'f_rating',
                  key: '評分',
                  type: 'number',
                  value: Number((((i * 7) % 50) / 10 + 0.1).toFixed(1)),
                  source: 'manual',
                },
              ]),
          {
            attributeId: 'f_status',
            key: '狀態',
            type: 'enum',
            value: statuses[i % statuses.length],
            source: 'manual',
          },
          { attributeId: 'f_tags', key: '標籤', type: 'tags', value: tags, source: 'manual' },
          {
            attributeId: 'f_release',
            key: '發售日',
            type: 'date-only',
            value: `202${i % 6}-${String((i % 12) + 1).padStart(2, '0')}-${String((i % 28) + 1).padStart(2, '0')}`,
            source: 'manual',
          },
          {
            attributeId: 'f_author',
            key: '作者',
            type: 'string',
            value: creators[i % creators.length],
            source: 'manual',
          },
          {
            attributeId: 'f_circle',
            key: '社團',
            type: 'string',
            value: `Circle-${String((i % 16) + 1).padStart(2, '0')}`,
            source: 'manual',
          },
          {
            attributeId: 'f_series',
            key: '系列',
            type: 'string',
            value: `Series ${(i % 12) + 1}`,
            source: 'manual',
          },
          {
            attributeId: 'f_lang',
            key: '語言',
            type: 'enum',
            value: langs[i % langs.length],
            source: 'manual',
          },
          {
            attributeId: 'f_length',
            key: '時長／頁數',
            type: 'number',
            value: 30 + (i % 240),
            source: 'manual',
          },
          {
            attributeId: 'f_fav',
            key: '精選收藏',
            type: 'boolean',
            value: i % 3 === 0,
            source: 'manual',
          },
          {
            attributeId: 'f_url',
            key: '官網連結',
            type: 'url',
            value: `https://example.invalid/work/${i + 1}`,
            source: 'manual',
          },
          {
            attributeId: 'f_code',
            key: '編號',
            type: 'string',
            value: `STRESS-${String(i + 1).padStart(4, '0')}`,
            source: 'manual',
          },
          {
            attributeId: 'f_ver',
            key: '版本',
            type: 'string',
            value: `v1.${i % 9}.${i % 4}`,
            source: 'manual',
          },
          ...(i % 4 === 0
            ? []
            : [
                {
                  attributeId: 'f_note',
                  key: '備註',
                  type: 'string',
                  value: `壓力測試備註 #${i + 1}：含中英日混排 ABC-123 テスト`,
                  source: 'manual',
                },
              ]),
          {
            attributeId: 'f_synopsis',
            key: '長簡介',
            type: 'string',
            value:
              `這是第 ${i + 1} 筆作品的長篇簡介，用來測試卡片截斷、詳情面板捲動與全文搜尋效能。`.repeat(
                6
              ),
            source: 'manual',
          },
        ]
        record.attributes = attrs
        await saveFolder(row.path, record, record.revision, { hide: false })
      }
    )

    // Plant realistic anomalies on the Anomalies project (duplicate IDs, corrupt JSON with .bak, stopped folders).
    for (const [origDir, copyDir] of dupPairs) {
      const origRecord = await fs.readFile(folderFile(origDir))
      await fs.writeFile(folderFile(copyDir), origRecord)
    }
    for (const dir of corruptDirs) {
      const file = folderFile(dir)
      const validBackup = await fs.readFile(file)
      await fs.writeFile(`${file}.bak`, validBackup)
      await fs.writeFile(file, '{ "corrupted": true, broken_json ')
    }
    // Mark 6 folders as stopped using the real cleanup(restart=false) flow.
    const anomalyProject = library.state.projects.find(
      (p) => p.project?.name === '壓測 · 異常與邊界問題集'
    )?.project
    if (anomalyProject) {
      const stopRows = library.state.rows.filter(
        (r) => r.projectId === anomalyProject.projectId && r.name.startsWith('03 · 已停止記錄 ')
      )
      for (const row of stopRows) {
        const preview = await library.previewCleanup(row.rowId, 'folder')
        await library.cleanup(preview.token, false)
      }
    }
    // Rescan so ProblemsDialog immediately reflects every planted anomaly.
    await library.scan()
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
          webtoonStrips: WEBTOON_STRIPS,
          cbzPages: CBZ_PAGES,
          giantFiles: GIANT_FILES,
          novelChapters: NOVEL_CHAPTERS,
        },
      },
      null,
      2
    )
  )
  const seconds = ((Date.now() - started) / 1000).toFixed(1)
  console.log(
    `Ready in ${seconds}s: 6 stress projects (${MUSIC_COUNT} music, ${GAME_COUNT} games/${ENGINE_SPECS.length} engines, ${GALLERY_IMAGES}-img gallery + webtoon + 4K + ${CBZ_PAGES}p CBZ, mixed deep tree w/ 15 fields, ${GIANT_FILES}-file folder + ${NOVEL_CHAPTERS}ch novel, anomalies).`
  )
}

async function ensureBuilt() {
  try {
    await fs.access(path.resolve('.output/app/main/main.js'))
  } catch {
    throw new Error('Built app not found (.output/app/main/main.js). Run `pnpm build` first.')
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

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
