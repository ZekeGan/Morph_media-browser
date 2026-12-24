import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  matchingSubtitles,
  subtitleFileLanguage,
  subtitleLanguages,
} from '../src/shared/subtitleMatch'

const pick = (video: string, names: string[], wanted: string[] = []) =>
  matchingSubtitles(
    video,
    names.map((name) => ({ name })),
    wanted
  ).map((file) => file.name)

test('only the same name, alone or followed by languages and flags, belongs to a video', () => {
  const mine = [
    'Movie.srt',
    'movie.ASS',
    'Movie.zh-TW.srt',
    'Movie.zh-Hans.default.srt',
    'Movie.chs&eng.srt',
    'Movie_en-US.srt',
    'Movie [繁中].srt',
    'Movie.简体&英文.ass',
    'Movie.pt-BR.forced.srt',
  ]
  const others = [
    'Movie 2.srt',
    'Movie.2.en.srt',
    'Movies.srt',
    'Movie.S01E02.srt',
    'Movie.SubGroup.srt',
    'Other.srt',
    'The Movie.srt',
  ]
  assert.deepEqual(pick('Movie.mkv', [...mine, ...others]).sort(), [...mine].sort())
  assert.deepEqual(pick('[G] Show - 01 [1080p].mkv', ['[G] Show - 01 [1080p].sc.ass']), [
    '[G] Show - 01 [1080p].sc.ass',
  ])
  assert.deepEqual(pick('Show 01.mkv', ['Show 02.srt', 'Show 010.srt']), [])
})

test('the wanted language comes first, then a file that names none, and a forced one last', () => {
  const names = ['A.en.srt', 'A.srt', 'A.sc.srt', 'A.tc.srt', 'A.ja.forced.srt', 'A.jp.srt']
  assert.equal(pick('A.mp4', names, ['zh-Hant'])[0], 'A.tc.srt')
  assert.equal(pick('A.mp4', names, ['zh-Hans'])[0], 'A.sc.srt')
  assert.equal(pick('A.mp4', names, ['ja', 'zh-Hant'])[0], 'A.jp.srt')
  assert.equal(pick('A.mp4', names, ['ko', 'en'])[0], 'A.en.srt')
  assert.equal(pick('A.mp4', names, ['fr'])[0], 'A.srt')
  assert.equal(pick('A.mp4', names, ['ja']).at(-1), 'A.ja.forced.srt')
  // The other Chinese writing is still better than another language.
  assert.equal(pick('A.mp4', ['A.en.srt', 'A.srt', 'A.chs.srt'], ['zh-Hant'])[0], 'A.chs.srt')
  assert.equal(pick('A.mp4', ['A.chs.srt', 'A.chi.srt'], ['zh-Hant'])[0], 'A.chi.srt')
})

test('languages are read from tags, names and characters', () => {
  assert.deepEqual(subtitleLanguages('zh-TW'), ['zh-Hant'])
  assert.deepEqual(subtitleLanguages('chi'), ['zh'])
  assert.deepEqual(subtitleLanguages('en-GB'), ['en'])
  assert.deepEqual(subtitleLanguages('繁日'), ['zh-Hant', 'ja'])
  assert.deepEqual(subtitleLanguages('constructor'), [])
  assert.deepEqual(subtitleLanguages(undefined), [])
  assert.equal(subtitleFileLanguage('A.mkv', 'A.cht.srt'), 'zh-Hant')
  assert.equal(subtitleFileLanguage('A.mkv', 'B.cht.srt'), undefined)
})
