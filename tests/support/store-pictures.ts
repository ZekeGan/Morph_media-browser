// The itch.io page banner and cover, made of real pieces of the program's window next to the name.
//   pnpm shot:docs store    writes docs/brand/store/itch-banner.png and itch-cover.png
import fs from 'node:fs/promises'
import path from 'node:path'
import { chromium, type Page } from 'playwright-core'

type Area = { x: number; y: number; width: number; height: number }
// `width` and `height` in the window's own pixels; the picture itself has SHARP times as many.
type Piece = { data: string; width: number; height: number }

const SHARP = 3
// Twice the size itch.io shows them at: the page is 960 wide, the cover 630 × 500.
const BANNER = { width: 1920, height: 600 }
const COVER = { width: 1260, height: 1000 }

// Sharp pictures of parts of the window.
async function camera(page: Page) {
  const { width, height } = page.viewportSize()!
  const session = await page.context().newCDPSession(page)
  await session.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: SHARP,
    mobile: false,
  })
  const take = async (area: Area): Promise<Piece> => {
    const { data } = await session.send('Page.captureScreenshot', {
      format: 'png',
      clip: { ...area, scale: 1 },
    })
    return { data, width: area.width, height: area.height }
  }
  const show = async (view: string) => {
    await page.locator('.center-mode').getByText(view, { exact: true }).click()
    await page.mouse.move(5, height - 10)
    await page.waitForTimeout(1200)
  }
  return { take, show }
}

export async function takeCards(page: Page) {
  const { take, show } = await camera(page)
  await show('Card')
  // Cards in one row are stretched to the same height; here each is taken as tall as its own content.
  await page.addStyleTag({
    content: '.folder-card { align-self: start; height: auto !important; }',
  })
  await page
    .locator('.folder-card')
    .filter({ hasText: /\d:\d\d/ })
    .waitFor({ timeout: 20_000 })
  const card = async (work: string) =>
    take((await page.locator('.folder-card').filter({ hasText: work }).boundingBox())!)
  return {
    book: await card('Moonlit Garden'),
    album: await card('Low Tide Radio'),
    game: await card('Stardust Train'),
    video: await card('Harbor Lights'),
  }
}

// The whole tree, its nodes drawn as cards, with some space around it.
export async function takeTree(page: Page) {
  const { take, show } = await camera(page)
  await show('Tree')
  return take(
    await page.locator('.react-flow__node').evaluateAll((items) => {
      const boxes = items.map((item) => item.getBoundingClientRect())
      const x = Math.min(...boxes.map((b) => b.left)) - 14
      const y = Math.min(...boxes.map((b) => b.top)) - 14
      const right = Math.max(...boxes.map((b) => b.right)) + 14
      const bottom = Math.max(...boxes.map((b) => b.bottom)) + 14
      return { x, y, width: right - x, height: bottom - y }
    })
  )
}

export async function drawStorePictures(
  { book, album, game, video }: Awaited<ReturnType<typeof takeCards>>,
  tree: Piece,
  out: string
) {
  // Without the empty edge of its file.
  const wordmark = (
    await fs.readFile(path.resolve('docs/brand/morph-wordmark-dark.svg'), 'utf8')
  ).replace(/viewBox="[^"]*"/, 'viewBox="0 0 2861 784"')
  const name = (x: number, y: number, wide: number) =>
    `<div class="name" style="left:${x}px;top:${y}px;width:${wide}px">${wordmark}</div>`
  const picture = (piece: Piece, x: number, y: number, wide: number, round: number) =>
    `<img src="data:image/png;base64,${piece.data}" style="left:${x}px;top:${y}px;width:${wide}px;border-radius:${round}px">`
  const tall = (piece: Piece, wide: number) => (piece.height * wide) / piece.width

  // A book, an album, and a game above a video, all together as tall as the book.
  const cardsTall = (wide: number) => tall(book, wide)
  const cards = (x: number, y: number, wide: number, gap: number, round: number) =>
    picture(book, x, y, wide, round) +
    picture(album, x + wide + gap, y, wide, round) +
    picture(game, x + 2 * (wide + gap), y, wide, round) +
    picture(video, x + 2 * (wide + gap), y + cardsTall(wide) - tall(video, wide), wide, round)

  // Cards on the left, the same works as a tree on the right.
  const cardWide = 264
  const cardsAt = 490
  const sideAt = cardsAt + 3 * (cardWide + 16) + 16
  const top = (BANNER.height - cardsTall(cardWide)) / 2
  // As wide as fits, and together no taller than the cards.
  const sideWide = Math.min(BANNER.width - sideAt - 48, cardsTall(cardWide) / tall(tree, 1))
  const banner =
    name(64, 198, 360) +
    `<div class="line" style="left:64px;top:326px;font-size:36px">The same collection,<br>shown a different way.</div>` +
    cards(cardsAt, top, cardWide, 16, 10) +
    picture(tree, sideAt, (BANNER.height - tall(tree, sideWide)) / 2, sideWide, 10)

  const cover = name(72, 50, 600) + cards(72, 260, 356, 24, 13)

  await fs.mkdir(out, { recursive: true })
  const browser = await chromium.launch({ channel: 'msedge' })
  try {
    const sheet = await browser.newPage()
    for (const [name, size, body] of [
      ['itch-banner', BANNER, banner],
      ['itch-cover', COVER, cover],
    ] as const) {
      await sheet.setViewportSize(size)
      await sheet.setContent(
        `<!doctype html><meta charset="utf-8"><style>
          body { margin: 0; overflow: hidden; background: #202124; color: #f2f2f2;
            font-family: 'Segoe UI Variable Display', 'Segoe UI', sans-serif; }
          body > * { position: absolute; }
          .name svg { display: block; }
          .line { color: #abd7cb; font-family: Bahnschrift; font-weight: 600; line-height: 1.3; }
        </style>${body}`
      )
      const file = path.join(out, name + '.png')
      await sheet.screenshot({ path: file })
      console.log(file)
    }
  } finally {
    await browser.close()
  }
}
