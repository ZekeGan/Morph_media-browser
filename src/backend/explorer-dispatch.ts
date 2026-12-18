// Runs one explorer:request from the renderer against an Explorer instance. main.ts validates
// the IPC sender and request shape first (ipc-requests.ts); this module routes each action.
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { type ExplorerRequest, type ExplorerResponse, type FolderFacts } from '../shared/explorer'
import { httpUrl } from '../shared/fields'
import { KEY_REJECTED, keySite } from '../shared/keys'
import { mediaUrl } from '../shared/mediaUrl'
import { fmt } from '../shared/message'
import { completionNotice } from '../shared/notifications'
import { parseSubtitles } from '../shared/subtitles'
import { externalPlayerArgs } from '../shared/videoPlayer'

import { epubIndex, openArchive } from './archive'
import { coreOperation } from './core'
import * as embeddedFns from './embedded-subtitles'
import { type Explorer, SUBTITLE_EXTENSIONS } from './explorer'
import * as streamFns from './explorer-stream'
import type { Launch } from './library'
import { probeFile } from './media-files'
import { readNovel } from './novel'
import { metadata, SourceError } from './sources'

export async function dispatchRequest(
  ex: Explorer,
  req: ExplorerRequest
): Promise<ExplorerResponse> {
  if (req.action === 'visit') return ex.after(await ex.library.visit(req.rowId))
  if (!req || typeof req.action !== 'string') throw new Error('無效的操作')
  switch (req.action) {
    case 'warmThumbnails':
      ex.warmThumbnails(req.rowIds)
      return {}
    case 'archive': {
      const file = await ex.file(req.rowId, req.fileId)
      if (
        ![
          'application/zip',
          'application/vnd.comicbook-rar',
          'application/x-7z-compressed',
        ].includes(file.mime)
      ) {
        throw new Error('不是漫畫壓縮檔（ZIP／CBZ、RAR／CBR、7z／CB7）')
      }
      const index = await openArchive(file.file)
      const token = randomUUID()
      ex.remember(token, { file: file.file, index })
      return {
        content: {
          entries: index.images.map((entry, i) => ({
            id: token + '-' + i,
            name: entry.name,
            kind: 'image',
            mime: entry.mime,
            size: entry.size,
            modified: index.modified,
            url: mediaUrl(`archive/${req.rowId}/${req.fileId}/${token}/${i}`),
          })),
          notices: [],
        },
      }
    }
    case 'overview':
      return { overview: await ex.overview(req) }
    case 'fileProbe':
    case 'openFile':
    case 'revealFile': {
      // Only files the row published (resolved through the scoped file table) are ever touched.
      const entry = await ex.file(req.rowId, req.fileId)
      if (req.action === 'openFile') {
        if (!/^(video|audio)\//.test(entry.mime)) {
          throw new Error('只能用系統預設程式開啟影音檔案')
        }
        await ex.desktop.open(entry.file)
        return {}
      }
      if (req.action === 'revealFile') {
        if (!ex.desktop.reveal) throw new Error('目前環境無法顯示檔案位置')
        ex.desktop.reveal(entry.file)
        return {}
      }
      return { probe: { kind: await probeFile(entry.file) } }
    }
    case 'openExternalPlayer': {
      // R-431: the file comes from the row's file table; the program only from the app settings (main side).
      const entry = await ex.file(req.rowId, req.fileId)
      if (!/^(video|audio)\//.test(entry.mime)) throw new Error('只能用外部播放器開啟影音檔案')
      const player = ex.desktop.videoPlayer?.()
      if (!player) {
        await ex.desktop.open(entry.file)
        return {}
      }
      if (
        !(await fs.stat(player).then(
          (s) => s.isFile(),
          () => false
        ))
      ) {
        throw new Error('找不到外部播放器；請到應用程式設定重新指定')
      }
      // The position is only passed on when it is a sane number (an invalid one starts from the beginning).
      await ex.desktop.launch(player, externalPlayerArgs(player, entry.file, req.time))
      return {}
    }
    // R-646: changes of one folder's record are checked and written by rust/core/src/library/edits.rs.
    case 'subtitleTrack':
    case 'attributes':
    case 'restoreAttribute':
    case 'removeSource':
    case 'boundary':
    case 'banner':
    case 'actionVisible':
    case 'targetLocale':
    case 'targetArgs':
    case 'unbindTarget':
    case 'cellImage':
      return ex.after(await ex.library.edit(req.rowId, req.revision, req))
    case 'openExternal':
      if (!httpUrl(req.url) || !ex.desktop.external) throw new Error('網址無法開啟')
      await ex.desktop.external(req.url)
      return {}
    case 'search':
      await ex.index.sync(ex.library)
      return {
        search: await ex.index.search(
          req.query,
          req.projectId,
          req.offset,
          req.limit,
          req.queryAst
        ),
      }
    case 'rebuildIndex':
      await ex.index.sync(ex.library, true)
      return { notice: { level: 'success', message: '索引已依資料夾資訊重建' } }
    case 'content':
      return { content: await ex.content(req.rowId, req.limit, req.cursor, req.sort) }
    case 'batch':
    case 'folderKinds': {
      // Each folder keeps its own record: one that cannot be written is reported and the rest still change.
      const { saved, failed } = await ex.library.editMany(req)
      const failures = failed.map(([rowId, why]) => `${rowId}: Error: ${why}`)
      const more = failures.length ? fmt('\n失敗（已成功項目保留）：\n') + failures.join('\n') : ''
      const snapshot = ex.library.snapshot()
      ex.keepIndexed()
      return {
        snapshot,
        notice: completionNotice(
          saved,
          failures.length,
          req.action === 'batch'
            ? fmt('批次保存 {0} 筆{1}', saved, more)
            : fmt('已指定 {0} 個資料夾的類型{1}', saved, more)
        ),
      }
    }
    case 'reading':
      return ex.after(await ex.library.editNow(req.rowId, req))
    case 'folderKind':
      return {
        ...ex.after(await ex.library.edit(req.rowId, req.revision, req)),
        notice: { level: 'success' as const, message: '已更新資料夾類型' },
      }
    case 'playback': {
      const f = await ex.file(req.rowId, req.fileId)
      if (!f.mime.startsWith('video/')) throw new Error('不是影片')
      return ex.after(await ex.library.edit(req.rowId, req.revision, req))
    }
    // R-646: game buttons, their targets and the game page's own buttons are checked by rust/core/src/library/targets.rs.
    // It names each dialog to show before it can go on, and what to open or start; that is done here.
    case 'bindTarget':
    case 'chooseSaveFolder': {
      if (req.action === 'chooseSaveFolder' && req.clear) {
        return ex.after(await ex.library.edit(req.rowId, req.revision, req))
      }
      const chosen: string[] = []
      for (;;) {
        const next = await ex.library.pick(req.rowId, req.revision, req, chosen)
        if (!next) break
        const file = await ex.desktop.choose(next.choose, next.at)
        if (!file) return { cancelled: true }
        chosen.push(file)
      }
      return ex.after(ex.library.snapshot())
    }
    case 'runTarget': {
      const plan = await ex.library.launch(req.rowId, req.templateId, {
        flashPlayer: ex.desktop.flashPlayer?.(),
        localeEmulator: ex.desktop.localeEmulator?.(),
      })
      await carryOut(ex, plan)
      return { notice: { level: 'success', message: '已開啟指定目標' } }
    }
    case 'gameExtras': {
      const extras = await ex.library.extras(
        req.rowId,
        {
          steamReady: !!ex.desktop.protocolReady?.('steam'),
          localeEmulator: ex.desktop.localeEmulator?.(),
          flashPlayer: !!ex.desktop.flashPlayer?.(),
        },
        os.homedir()
      )
      return { extras }
    }
    // R-409: whether the extra buttons of several games can be used, for the cards on screen.
    case 'gameAvailability': {
      const steamReady = !!ex.desktop.protocolReady?.('steam')
      return { availability: await ex.library.availability(req.rowIds, steamReady, os.homedir()) }
    }
    case 'runExtra': {
      if (req.extra === 'store' && !ex.desktop.external) throw new Error('這個資料夾沒有商店網址')
      const steamReady = !!ex.desktop.protocolReady?.('steam') && !!ex.desktop.external
      await carryOut(ex, await ex.library.extra(req.rowId, req.extra, steamReady, os.homedir()))
      return {}
    }
    case 'addSuggestion':
      return ex.after(await ex.library.addSuggestion(req.rowId, req.revision, req.name))
    case 'keyStatus':
      return { keys: (await ex.desktop.keyStore?.status()) ?? {} }
    case 'setKey': {
      if (!ex.desktop.keyStore) throw new Error('無法保存金鑰')
      await ex.desktop.keyStore.set(req.site, req.values)
      return { keys: await ex.desktop.keyStore.status() }
    }
    case 'clearKey': {
      await ex.desktop.keyStore?.clear(req.site)
      return { keys: (await ex.desktop.keyStore?.status()) ?? {} }
    }
    case 'testKey': {
      // The key works when the site answers with or without the sample work; only a refusal fails the test.
      const definition = keySite(req.site)
      const store = ex.desktop.keyStore
      if (!definition || !store) throw new Error('沒有這個網站')
      let result: 'ok' | 'failed' = 'ok'
      try {
        await metadata(definition.sample, undefined, { keyFor: (site) => store.get(site) })
      } catch (error) {
        if (
          (error instanceof SourceError && error.kind === 'restricted') ||
          (error instanceof Error && error.message === KEY_REJECTED)
        ) {
          result = 'failed'
        }
        // Not reaching the site says nothing about the key (R-461: nor does a busy or slow site).
        else if (error instanceof SourceError && ['offline', 'busy', 'slow'].includes(error.kind)) {
          throw error
        }
      }
      await store.mark(req.site, result)
      return { keys: await store.status() }
    }
    case 'folderFacts': {
      const folderFacts: Record<string, FolderFacts> = Object.create(null)
      for (const rowId of new Set(req.rowIds)) {
        try {
          // The same guard as the folder's content: no unreadable, stopped or game-protected folder.
          const row = await ex.library.readableRow(rowId)
          folderFacts[rowId] = await ex.facts.read(row.path)
        } catch {
          // Left out; the card keeps its dash.
        }
      }
      return { folderFacts }
    }
    case 'audioTags':
      return { audioTags: await streamFns.audioTags(ex, req.rowId, req.fileIds) }
    case 'novel': {
      const file = await ex.file(req.rowId, req.fileId)
      if (!/\.(txt|epub|md)$/i.test(file.file)) throw new Error('不是文字書（TXT／EPUB／MD）')
      // EPUB pictures reuse the read-only archive stream, registered like a comic archive.
      const token = randomUUID()
      const novel = await readNovel(file.file, (number) =>
        mediaUrl(`archive/${req.rowId}/${req.fileId}/${token}/${number}`)
      )
      if (novel.format === 'epub' && (!req.summary || novel.cover)) {
        ex.remember(token, { file: file.file, index: await epubIndex(file.file) })
      }
      // R-338: the file page only needs the title, author, cover and chapter names.
      if (req.summary) {
        return {
          novel: {
            ...novel,
            chapters: novel.chapters.map((chapter) => ({ title: chapter.title })),
            images: undefined,
          },
        }
      }
      return { novel }
    }
    case 'novelProgress':
    case 'volumeProgress': {
      // Saved onto the record as it is now, like the other reading places (R-648).
      const file = await ex.file(req.rowId, req.fileId)
      return ex.after(await ex.library.editNow(req.rowId, req, path.basename(file.file)))
    }
    // R-309, R-320, R-431: the programs of the app settings, picked in a dialog and checked by Rust.
    case 'chooseLocaleEmulator':
      return chooseProgram(ex, 'localeEmulator', req.clear)
    case 'chooseFlashPlayer':
      return chooseProgram(ex, 'flashPlayer', req.clear)
    case 'chooseVideoPlayer':
      return chooseProgram(ex, 'videoPlayer', req.clear)
    case 'listShortcuts':
      return { shortcuts: await ex.library.shortcuts(req.rowId) }
    case 'chooseSubtitle': {
      return ex.chooseSubtitle(req.rowId)
    }
    case 'embeddedSubtitles':
      return embeddedFns.embeddedList(ex, req.rowId, req.fileId, req.early)
    case 'embeddedSubtitle':
      return embeddedFns.embeddedText(ex, req.rowId, req.fileId, req.track, req.early, req.time)
    case 'embeddedPictures':
      return embeddedFns.embeddedPictures(ex, req.rowId, req.fileId, req.track, req.early, req.time)
    case 'subtitle': {
      let file: string
      let portable = false
      let token = req.fileId ?? req.externalToken ?? ''
      if (req.fileId) {
        const f = await ex.file(req.rowId, req.fileId)
        if (!SUBTITLE_EXTENSIONS.includes(path.extname(f.file).toLowerCase())) {
          throw new Error('字幕格式未支援')
        }
        file = f.file
        portable = true
      } else {
        const external = ex.externals.get(`${req.rowId}/${token}`)
        if (!external || external.rowId !== req.rowId) throw new Error('外部字幕未授權')
        file = external.file
      }
      if ((await fs.stat(file)).size > 5 * 1024 * 1024) throw new Error('字幕過大')
      const bytes = await fs.readFile(file)
      const text = new TextDecoder(req.encoding ?? 'utf-8', { fatal: true }).decode(bytes)
      parseSubtitles(text)
      if (req.import && !portable) {
        // R-646: Rust copies it into the folder's data and lists it in the record.
        token = await ex.library.importSubtitle(
          req.rowId,
          file,
          createHash('sha256').update(bytes).digest('hex')
        )
        portable = true
        await ex.content(req.rowId)
      }
      return {
        subtitle: { token, name: path.basename(file), text, portable },
        snapshot: ex.library.snapshot(),
      }
    }
    case 'deleteImage':
      // One record write drops the picture and every reference to it; the file goes only after that (R-646: in Rust).
      return ex.after(await ex.library.deleteImage(req.rowId, req.revision, req.assetId))
    case 'imageUrlPreview':
      return { imagePreview: await ex.imageUrlPreview(req.url) }
    case 'imageUrlApply':
      return ex.after(await ex.applyImageUrl(req))
    case 'metadataPreview':
      return {
        preview: await ex.metadataPreview(req.source, req.provider, {
          release: req.release,
          trackCount: req.trackCount,
        }),
      }
    case 'metadataApply':
      return ex.after(await ex.applyMetadata(req))
    default:
      throw new Error('不支援的操作')
  }
  return ex.after(await ex.library.scan())
}

// Opens or starts what Rust worked out for a game button (R-646); a program started for a game counts its play time.
async function carryOut(ex: Explorer, plan: Launch) {
  if ('external' in plan) {
    if (!ex.desktop.external) throw new Error('網址無法開啟')
    await ex.desktop.external(plan.external)
  } else if ('open' in plan) {
    await ex.desktop.open(plan.open)
  } else {
    const played = plan.played
    await ex.desktop.launch(
      plan.launch,
      plan.args,
      played ? (started, ended) => ex.desktop.played?.(played, started, ended) : undefined
    )
  }
}

const programs = {
  localeEmulator: { cannot: '無法設定 Locale Emulator', set: 'setLocaleEmulator' },
  flashPlayer: { cannot: '無法設定 Flash 播放器', set: 'setFlashPlayer' },
  videoPlayer: { cannot: '無法設定外部影片播放器', set: 'setVideoPlayer' },
} as const

// A program of the app settings, picked in a dialog and checked by Rust (rust/core/src/library/targets.rs); `clear` forgets it.
async function chooseProgram(
  ex: Explorer,
  kind: keyof typeof programs,
  clear: boolean | undefined
): Promise<ExplorerResponse> {
  const { cannot, set } = programs[kind]
  if (!ex.desktop[set]) throw new Error(cannot)
  if (clear) {
    await ex.desktop[set]!(undefined)
    return {}
  }
  const chosen = await ex.desktop.choose('exe')
  if (!chosen) return { cancelled: true }
  const file = await coreOperation<string>('programPath', { path: chosen, kind })
  await ex.desktop[set]!(file)
  return { [kind]: file }
}
