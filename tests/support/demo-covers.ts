// Original cover art for the sample library: one flat drawing per made-up work, so the documentation and store pictures
// show different kinds of works without any third-party artwork. Edge draws the SVGs (renderSvg).
// Cards crop covers to about a square, so the parts that matter stay between y 150 and y 850 of a 720 × 1000 cover.
import { chromium } from 'playwright-core'

export type Art = { width: number; height: number; body: string }

// The same "random" numbers every time, so the pictures do not change between runs.
function numbers(seed: number) {
  let state = seed * 7919 + 13
  return (from: number, to: number) => {
    state = (state * 1103515245 + 12345) % 2147483648
    return Math.round(from + (state / 2147483648) * (to - from))
  }
}

const times = (count: number, draw: (index: number) => string) =>
  Array.from({ length: count }, (_, index) => draw(index)).join('')
const box = (x: number, y: number, w: number, h: number, fill: string, more = '') =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}" ${more}/>`
const dot = (x: number, y: number, r: number, fill: string, more = '') =>
  `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}" ${more}/>`
const shape = (d: string, fill: string, more = '') => `<path d="${d}" fill="${fill}" ${more}/>`
const line = (d: string, stroke: string, width: number, more = '') =>
  `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round" ${more}/>`
const words = (text: string, x: number, y: number, size: number, fill: string, more = '') =>
  `<text x="${x}" y="${y}" font-size="${size}" fill="${fill}" ${more}>${text}</text>`
const fade = (id: string, ...colours: string[]) =>
  `<linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1">${colours
    .map((colour, i) => `<stop offset="${i / (colours.length - 1)}" stop-color="${colour}"/>`)
    .join('')}</linearGradient>`
const portrait = (body: string): Art => ({ width: 720, height: 1000, body })
const stars = (seed: number, count: number, bottom: number, fill = '#fff') => {
  const next = numbers(seed)
  return times(count, () =>
    dot(next(0, 720), next(0, bottom), next(10, 34) / 10, fill, `opacity=".${next(3, 9)}"`)
  )
}
const pine = (x: number, y: number, h: number, fill: string) =>
  times(3, (i) => {
    const top = y - h + i * h * 0.24
    const half = h * (0.17 + i * 0.07)
    return shape(`M${x} ${top}L${x + half} ${top + h * 0.42}H${x - half}Z`, fill)
  }) + box(x - h * 0.03, y - h * 0.12, h * 0.06, h * 0.12, fill)

const amberCastle = portrait(
  `<defs>${fade('ac', '#5b1f3d', '#c4472f', '#f7a23b', '#ffd98a')}</defs>` +
    box(0, 0, 720, 1000, 'url(#ac)') +
    dot(360, 520, 190, '#ffe9b0') +
    shape('M0 700L130 590L260 690L420 600L560 690L720 580V1000H0Z', '#a2402f') +
    // Keep, side towers and their battlements.
    ['#4a1a2c'].map(
      (c) =>
        box(270, 420, 180, 380, c) +
        box(170, 520, 104, 280, c) +
        box(446, 520, 104, 280, c) +
        box(90, 640, 540, 160, c) +
        times(4, (i) => box(262 + i * 53, 392, 36, 34, c)) +
        times(3, (i) => box(162 + i * 38, 496, 26, 30, c) + box(454 + i * 38, 496, 26, 30, c)) +
        times(12, (i) => box(90 + i * 46, 618, 28, 28, c)) +
        line('M360 392V320', c, 7) +
        shape('M360 320L430 342L360 364Z', '#ffd98a')
    ) +
    times(3, (i) => box(306 + i * 44, 480, 20, 44, '#ffc45e', 'rx="10"')) +
    box(204, 570, 20, 40, '#ffc45e', 'rx="10"') +
    box(496, 570, 20, 40, '#ffc45e', 'rx="10"') +
    shape('M310 800V720Q360 660 410 720V800Z', '#ffc45e') +
    shape('M0 800Q200 750 360 800T720 790V1000H0Z', '#2c0f1f') +
    words(
      'AMBER',
      360,
      238,
      100,
      '#fff0c9',
      'text-anchor="middle" font-family="Georgia" font-weight="700" letter-spacing="14"'
    ) +
    words(
      'CASTLE',
      360,
      296,
      44,
      '#fff0c9',
      'text-anchor="middle" font-family="Georgia" letter-spacing="34"'
    )
)

const mistyTown = portrait(
  `<defs>${fade('mt', '#10202b', '#2f5560', '#86a6a1')}</defs>` +
    box(0, 0, 720, 1000, 'url(#mt)') +
    dot(588, 330, 54, '#dfeade', 'opacity=".85"') +
    [
      { seed: 3, y: 560, fill: '#527a7e', light: '' },
      { seed: 8, y: 670, fill: '#2f5058', light: '#f3cf7a' },
      { seed: 5, y: 790, fill: '#14252d', light: '#ffc861' },
    ]
      .map(({ seed, y, fill, light }) => {
        const next = numbers(seed)
        return (
          times(8, (i) => {
            const x = i * 98 - 30 + next(-10, 10)
            const top = y - next(60, 190)
            return (
              box(x, top, 92, 1000 - top, fill) +
              shape(`M${x - 10} ${top}L${x + 46} ${top - next(50, 96)}L${x + 102} ${top}Z`, fill) +
              (light && next(0, 10) > 3 ? box(x + 22, top + 34, 18, 28, light) : '') +
              (light && next(0, 10) > 5 ? box(x + 54, top + 34, 18, 28, light) : '')
            )
          }) + `<ellipse cx="360" cy="${y + 40}" rx="560" ry="46" fill="#c4d5cd" opacity=".32"/>`
        )
      })
      .join('') +
    line('M360 1000V640', '#081116', 12) +
    dot(360, 632, 96, '#ffd36e', 'opacity=".25"') +
    box(338, 604, 44, 56, '#ffe2a0', 'rx="8"') +
    shape('M326 606L360 574L394 606Z', '#081116') +
    words(
      'MISTY TOWN',
      360,
      236,
      92,
      '#eef5ee',
      'text-anchor="middle" font-family="Bahnschrift" font-weight="300" letter-spacing="8" textLength="560"'
    )
)

const flower = (x: number, y: number, size: number, fill: string) =>
  line(`M${x} ${y}Q${x + 12} ${y + 90} ${x - 4} 1000`, '#1d4a3a', 7) +
  times(6, (i) => {
    const turn = (i * Math.PI) / 3
    return dot(x + Math.cos(turn) * size, y + Math.sin(turn) * size, size * 0.62, fill)
  }) +
  dot(x, y, size * 0.6, '#ffe08a')
const moonlitGarden = portrait(
  `<defs>${fade('mg', '#0c1838', '#20407a', '#4f86a8')}</defs>` +
    box(0, 0, 720, 1000, 'url(#mg)') +
    stars(4, 60, 620) +
    dot(360, 492, 218, '#fdf3cf') +
    dot(290, 420, 34, '#efe0b0') +
    dot(440, 540, 50, '#efe0b0') +
    dot(420, 380, 20, '#efe0b0') +
    // The wall and the cat on it.
    box(0, 690, 720, 310, '#17324a') +
    box(0, 676, 720, 26, '#234a66') +
    times(4, (row) =>
      times(7, (i) => box(i * 116 - (row % 2) * 58, 716 + row * 46, 106, 36, '#1d3d58', 'rx="5"'))
    ) +
    `<ellipse cx="372" cy="606" rx="62" ry="78" fill="#0a1020"/>` +
    dot(372, 508, 46, '#0a1020') +
    shape('M330 492L332 432L368 470Z M414 492L412 432L376 470Z', '#0a1020') +
    line('M424 660Q500 660 486 590T540 520', '#0a1020', 18) +
    flower(96, 640, 32, '#f7a6b9') +
    flower(178, 724, 24, '#f3f0ff') +
    flower(610, 690, 34, '#c9a4f0') +
    flower(676, 800, 24, '#f7a6b9') +
    words(
      'Moonlit',
      360,
      242,
      100,
      '#fff',
      'text-anchor="middle" font-family="Georgia" font-style="italic"'
    ) +
    words(
      'GARDEN',
      360,
      828,
      58,
      '#fff',
      'text-anchor="middle" font-family="Georgia" letter-spacing="30"'
    )
)

const paperLanterns = portrait(
  `<defs>${fade('pl', '#2b1033', '#6d2145', '#d0563f')}</defs>` +
    box(0, 0, 720, 1000, 'url(#pl)') +
    [
      [120, 330, 0.8, '#ffb347'],
      [560, 270, 0.95, '#ff7a4d'],
      [330, 480, 1.35, '#ffd166'],
      [610, 600, 0.9, '#ffb347'],
      [120, 640, 0.95, '#ff7a4d'],
    ]
      .map((item) => {
        const [x, y, s, fill] = item as [number, number, number, string]
        return (
          line(`M${x} 0V${y - 80 * s}`, '#1d0a22', 4) +
          dot(x, y, 150 * s, fill, 'opacity=".18"') +
          `<ellipse cx="${x}" cy="${y}" rx="${84 * s}" ry="${76 * s}" fill="${fill}"/>` +
          times(
            3,
            (i) =>
              `<ellipse cx="${x}" cy="${y}" rx="${(22 + i * 30) * s}" ry="${76 * s}" fill="none" stroke="#7a2438" stroke-opacity=".35" stroke-width="4"/>`
          ) +
          box(x - 34 * s, y - 88 * s, 68 * s, 18 * s, '#3a1230', 'rx="4"') +
          box(x - 34 * s, y + 70 * s, 68 * s, 18 * s, '#3a1230', 'rx="4"') +
          line(`M${x} ${y + 88 * s}v${46 * s}`, '#ffd9a0', 6 * s)
        )
      })
      .join('') +
    shape('M0 900L120 820L240 900L360 810L480 900L600 820L720 900V1000H0Z', '#1d0a22') +
    words(
      'PAPER',
      360,
      756,
      84,
      '#fff3dd',
      'text-anchor="middle" font-family="Trebuchet MS" font-weight="700" letter-spacing="10"'
    ) +
    words(
      'LANTERNS',
      360,
      816,
      50,
      '#fff3dd',
      'text-anchor="middle" font-family="Trebuchet MS" letter-spacing="14"'
    )
)

const tinRobot = portrait(
  box(0, 0, 720, 1000, '#ffcf3f') +
    times(14, (row) => times(11, (i) => dot(i * 72 + (row % 2) * 36, row * 74, 9, '#f5b51f'))) +
    line('M360 330V270', '#24333d', 12) +
    dot(360, 262, 20, '#ea4b3c') +
    box(236, 330, 248, 190, '#5aa9b5', 'rx="34" stroke="#24333d" stroke-width="12"') +
    dot(304, 416, 36, '#fff', 'stroke="#24333d" stroke-width="10"') +
    dot(416, 416, 36, '#fff', 'stroke="#24333d" stroke-width="10"') +
    dot(312, 420, 13, '#24333d') +
    dot(424, 420, 13, '#24333d') +
    line('M316 480Q360 506 404 480', '#24333d', 10) +
    box(262, 540, 196, 210, '#ea4b3c', 'rx="24" stroke="#24333d" stroke-width="12"') +
    box(296, 580, 128, 76, '#fff4d6', 'rx="8" stroke="#24333d" stroke-width="8"') +
    line('M314 624h22l14 -26l20 40l14 -14h22', '#24333d', 7) +
    dot(312, 700, 13, '#ffcf3f') +
    dot(360, 700, 13, '#fff4d6') +
    dot(408, 700, 13, '#5aa9b5') +
    line('M262 580Q180 600 176 690M458 580Q548 560 556 470', '#24333d', 22) +
    dot(176, 702, 26, '#5aa9b5', 'stroke="#24333d" stroke-width="10"') +
    dot(558, 456, 26, '#5aa9b5', 'stroke="#24333d" stroke-width="10"') +
    line('M320 750V850M400 750V850', '#24333d', 24) +
    box(0, 850, 720, 150, '#24333d') +
    words(
      'TIN ROBOT',
      360,
      230,
      84,
      '#24333d',
      'text-anchor="middle" font-family="Impact" letter-spacing="6"'
    ) +
    words(
      'DIARY',
      360,
      920,
      60,
      '#ffcf3f',
      'text-anchor="middle" font-family="Impact" letter-spacing="22"'
    )
)

const rainyLibrary = (() => {
  const next = numbers(12)
  const colours = ['#c65b4e', '#e0a458', '#5f8f8b', '#7d6b9e', '#d9c7a3', '#476a8a']
  const shelf = (x: number, y: number, w: number) => {
    let at = x
    let out = ''
    while (at < x + w - 18) {
      const wide = next(18, 34)
      const tall = next(76, 116)
      out += box(at, y - tall, wide - 3, tall, colours[next(0, 5)], 'rx="2"')
      at += wide
    }
    return out + box(x - 10, y, w + 20, 14, '#3b2a2a')
  }
  return portrait(
    box(0, 0, 720, 1000, '#5a4038') +
      box(170, 170, 380, 430, '#2f4a5e') +
      shape('M170 520L260 430L340 500L440 410L550 510V600H170Z', '#3d6076') +
      times(46, () => {
        const x = next(180, 540)
        const y = next(180, 560)
        return line(`M${x} ${y}l-6 26`, '#bcd6e0', 3, 'opacity=".7"')
      }) +
      box(170, 170, 380, 430, 'none', 'stroke="#f0dfc0" stroke-width="18"') +
      line('M360 170V600M170 385H550', '#f0dfc0', 12) +
      box(150, 600, 420, 22, '#f0dfc0') +
      times(5, (i) => shelf(16, 210 + i * 160, 118) + shelf(588, 210 + i * 160, 118)) +
      // A lamp and an open book under the window.
      box(140, 846, 440, 18, '#2f2020') +
      shape('M250 846Q320 806 360 836Q400 806 470 846Z', '#fff6e0') +
      line('M360 836V846', '#bfa98a', 4) +
      line('M546 846V740', '#e0a458', 9) +
      shape('M508 744L528 692H564L584 744Z', '#ffd36e') +
      words(
        'The Rainy',
        336,
        704,
        62,
        '#fbe9c8',
        'text-anchor="middle" font-family="Georgia" font-style="italic"'
      ) +
      words(
        'LIBRARY',
        336,
        766,
        50,
        '#fbe9c8',
        'text-anchor="middle" font-family="Georgia" letter-spacing="14"'
      )
  )
})()

const springWalk = portrait(
  `<defs>${fade('sw', '#bfe3ee', '#fdf0ea')}</defs>` +
    box(0, 0, 720, 1000, 'url(#sw)') +
    shape('M0 560Q180 480 380 550T720 520V1000H0Z', '#b9d99a') +
    shape('M0 660Q220 600 420 660T720 630V1000H0Z', '#8fc07a') +
    shape('M330 600Q420 700 300 790T220 1000H560Q470 860 470 770T366 600Z', '#f3dfbf') +
    [
      [110, 470, 1.25],
      [610, 440, 1.4],
      [250, 560, 0.62],
      [470, 560, 0.66],
    ]
      .map(([x, y, s]) => {
        const next = numbers(x)
        return (
          line(
            `M${x} ${y}V${y + 300 * s}M${x} ${y + 90 * s}l${-60 * s} ${-70 * s}M${x} ${y + 60 * s}l${54 * s} ${-60 * s}`,
            '#7a5148',
            20 * s
          ) +
          times(22, () =>
            dot(
              x + next(-110, 110) * s,
              y + next(-120, 40) * s,
              next(30, 56) * s,
              ['#f7b6c8', '#fbd0dc', '#ef98b2'][next(0, 2)]
            )
          )
        )
      })
      .join('') +
    // Someone with a red umbrella.
    line('M352 800V700', '#3a3540', 26) +
    dot(352, 676, 18, '#3a3540') +
    shape('M272 680Q352 580 432 680Q392 660 352 680Q312 660 272 680Z', '#e0483e') +
    times(26, (i) => dot((i * 137) % 720, 200 + ((i * 211) % 740), 6, '#f7a9bf'))
)

const seasideDusk = portrait(
  `<defs>${fade('sd', '#3b2a68', '#c2527c', '#ff9a62', '#ffd28a')}</defs>` +
    box(0, 0, 720, 1000, 'url(#sd)') +
    dot(360, 540, 120, '#fff1c4') +
    box(0, 560, 720, 440, '#3c4f86') +
    times(16, (i) =>
      box(
        360 - (150 - i * 5) + ((i * 53) % 46) - 23,
        576 + i * 22,
        (150 - i * 5) * 2,
        7,
        i % 3 ? '#ffb27a' : '#ffe0a8',
        'rx="4" opacity=".85"'
      )
    ) +
    shape('M0 560Q80 470 190 520T300 560Z', '#2b2352') +
    shape('M0 860Q200 800 400 870T720 850V1000H0Z', '#1d1a3d') +
    // A small sailing boat.
    shape('M480 640H610L584 676H506Z', '#1d1a3d') +
    shape('M542 632V500L606 622Z', '#fff4e0') +
    shape('M532 632V530L486 622Z', '#f6cfae') +
    times(3, (i) => line(`M${150 + i * 70} ${330 - i * 34}q16 -18 30 0q14 -18 30 0`, '#2b2352', 6))
)

const oldTown = portrait(
  box(0, 0, 720, 1000, '#cfe6e4') +
    dot(600, 200, 56, '#fff3cf') +
    [
      [0, 380, '#e2725b'],
      [148, 300, '#f2c14e'],
      [296, 350, '#5f9ea0'],
      [444, 270, '#e8a598'],
      [592, 360, '#8a9a5b'],
    ]
      .map((item) => {
        const [x, y, fill] = item as [number, number, string]
        return (
          box(x, y, 148, 1000 - y, fill) +
          shape(`M${x - 8} ${y}L${x + 74} ${y - 84}L${x + 156} ${y}Z`, '#8c3f34') +
          times(3, (row) =>
            times(2, (i) => {
              const left = x + 26 + i * 58
              const top = y + 46 + row * 110
              return (
                box(left, top, 38, 60, '#fdf6e3') +
                box(left + 4, top + 4, 30, 52, '#46606e') +
                line(`M${left + 19} ${top + 4}V${top + 56}`, '#fdf6e3', 4) +
                box(left - 5, top + 60, 48, 8, '#fdf6e3')
              )
            })
          )
        )
      })
      .join('') +
    box(0, 790, 720, 210, '#a08f80') +
    times(4, (row) =>
      times(9, (i) => box(i * 92 - (row % 2) * 46, 800 + row * 50, 82, 40, '#b3a292', 'rx="10"'))
    ) +
    // A bicycle in front of the houses.
    [250, 430].map((x) => dot(x, 772, 52, 'none', 'stroke="#2d2a32" stroke-width="8"')).join('') +
    line(
      'M250 772L306 690H398L430 772M306 690L342 772H250M342 772L398 690M398 690L390 656H420M306 690L298 664H278M298 664H320',
      '#2d2a32',
      8
    )
)

const mountainCabin = portrait(
  `<defs>${fade('mc', '#0e2140', '#345a86', '#f0a878')}</defs>` +
    box(0, 0, 720, 1000, 'url(#mc)') +
    stars(9, 40, 360) +
    shape('M-40 640L200 270L330 460L470 230L780 640Z', '#4a6c93') +
    shape(
      'M200 270L262 362L222 392L190 356L150 384L140 362Z M470 230L540 324L500 366L462 324L418 360L400 338Z',
      '#f4f7fb'
    ) +
    shape('M0 640Q200 540 400 620T720 580V1000H0Z', '#274a5e') +
    pine(80, 780, 300, '#12303c') +
    pine(180, 800, 220, '#1a3f4c') +
    pine(630, 780, 320, '#12303c') +
    pine(540, 790, 200, '#1a3f4c') +
    shape('M0 780Q240 720 460 780T720 760V1000H0Z', '#e8eef5') +
    box(262, 660, 200, 136, '#7a4a32') +
    times(4, (i) => line(`M262 ${686 + i * 28}H462`, '#5e3726', 5)) +
    shape('M232 668L362 566L492 668Z', '#f4f7fb') +
    box(420, 566, 30, 64, '#5e3726') +
    line('M436 548q-26 -30 4 -56t0 -56', '#dfe6ee', 12, 'opacity=".7"') +
    box(290, 700, 52, 46, '#ffd36e') +
    box(386, 696, 48, 100, '#3f2418') +
    line('M316 700V746M290 723H342', '#5e3726', 5)
)

const planet =
  dot(560, 400, 104, '#ffb26b') +
  dot(530, 372, 30, '#ffc890') +
  `<ellipse cx="560" cy="404" rx="184" ry="30" fill="none" stroke="#ffe0b0" stroke-width="12" transform="rotate(-16 560 404)"/>` +
  shape('M456 400A104 104 0 0 1 664 400Z', '#ffb26b', 'transform="rotate(-16 560 404)"')
// The track of light and the train on it.
const train =
  line('M-20 806Q360 640 760 700', '#fff0c0', 8, 'opacity=".9"') +
  line('M-20 830Q360 664 760 724', '#ffcf7a', 4, 'opacity=".7"') +
  [
    [70, 716, -20],
    [234, 662, -16],
    [402, 630, -6],
  ]
    .map(
      ([x, y, turn], i) =>
        `<g transform="rotate(${turn} ${x + 70} ${y + 30})">` +
        box(x, y - 26, 150, 78, '#14163f', 'rx="12"') +
        box(x, y + 30, 150, 10, '#f07f8f') +
        times(3, (k) => box(x + 16 + k * 44, y - 10, 30, 28, '#ffe08a', 'rx="4"')) +
        dot(x + 34, y + 56, 12, '#0a0a2a') +
        dot(x + 116, y + 56, 12, '#0a0a2a') +
        (i === 2
          ? shape(
              `M${x + 146} ${y - 26}Q${x + 208} ${y} ${x + 204} ${y + 52}H${x + 146}Z`,
              '#14163f'
            ) + dot(x + 188, y + 32, 9, '#fff3c4')
          : '') +
        '</g>'
    )
    .join('')
const stardustTrain = portrait(
  `<defs>${fade('st', '#0a0a2a', '#2b1a66', '#7a3b9b', '#f07f8f')}</defs>` +
    box(0, 0, 720, 1000, 'url(#st)') +
    stars(6, 130, 860) +
    planet +
    train +
    words(
      'STARDUST',
      360,
      238,
      104,
      '#fff',
      'text-anchor="middle" font-family="Bahnschrift" font-weight="700" textLength="560"'
    ) +
    words(
      'TRAIN',
      82,
      312,
      60,
      '#ffcf7a',
      'font-family="Bahnschrift" font-weight="300" letter-spacing="24"'
    )
)

const square = (body: string): Art => ({ width: 900, height: 900, body })
const lowTideRadio = square(
  box(0, 0, 900, 900, '#f4ead6') +
    dot(450, 400, 250, '#ef6a4c') +
    times(9, (i) =>
      line(
        `M60 ${430 + i * 42}` + times(3, () => 'q65 -36 130 0t130 0'),
        ['#12436d', '#1d6f8f', '#4aa5a8'][i % 3],
        22
      )
    ) +
    words('LOW TIDE RADIO', 60, 112, 72, '#12436d', 'font-family="Bahnschrift" font-weight="700"') +
    words(
      'songs from the shore',
      62,
      852,
      36,
      '#12436d',
      'font-family="Bahnschrift" font-weight="300" letter-spacing="4"'
    )
)

const nightBusTapes = square(
  box(0, 0, 900, 900, '#1b1530') +
    times(7, (i) =>
      box(0, 90 + i * 34, 900, 10 + i * 3, '#ff4f8b', `opacity="${0.12 + i * 0.09}"`)
    ) +
    box(120, 330, 660, 400, '#f3e9dc', 'rx="34"') +
    box(166, 372, 568, 214, '#ff4f8b', 'rx="14"') +
    box(166, 520, 568, 22, '#ffc145') +
    box(166, 552, 568, 34, '#36c2ce') +
    box(276, 446, 348, 104, '#1b1530', 'rx="52"') +
    [338, 562]
      .map(
        (x) =>
          dot(x, 498, 38, '#f3e9dc') +
          times(6, (i) =>
            box(x - 5, 462, 10, 18, '#1b1530', `transform="rotate(${i * 60} ${x} 498)"`)
          ) +
          dot(x, 498, 14, '#1b1530')
      )
      .join('') +
    shape('M250 730L290 640H610L650 730Z', '#d9cbb8') +
    dot(330, 690, 12, '#1b1530') +
    dot(570, 690, 12, '#1b1530') +
    words(
      'NIGHT BUS',
      200,
      430,
      48,
      '#fff',
      'font-family="Bahnschrift" font-weight="700" letter-spacing="4"'
    ) +
    words(
      'NIGHT BUS TAPES',
      450,
      826,
      66,
      '#f3e9dc',
      'text-anchor="middle" font-family="Bahnschrift" font-weight="300" letter-spacing="8"'
    )
)

const harbor =
  `<defs>${fade('hl', '#071326', '#123a5c', '#2f7f8c')}</defs>` +
  box(0, 0, 1280, 960, 'url(#hl)') +
  times(50, (i) => dot((i * 263) % 1280, (i * 97) % 430, 2 + (i % 3), '#fff', 'opacity=".7"')) +
  shape('M820 300L-40 190V430Z', '#ffe9a8', 'opacity=".42"') +
  shape('M820 300L1320 240V370Z', '#ffe9a8', 'opacity=".25"') +
  shape('M640 620Q820 520 1010 620Z', '#0a1a2b') +
  shape('M776 600L796 330H844L864 600Z', '#f1efe8') +
  shape('M788 440L793 384H847L852 440Z M780 550L785 494H855L860 550Z', '#d8483f') +
  box(782, 316, 76, 18, '#0a1a2b') +
  box(796, 272, 48, 46, '#fff3c0') +
  shape('M786 274L820 232L854 274Z', '#d8483f') +
  box(0, 610, 1280, 350, '#0c2a42') +
  times(18, (i) =>
    box(
      300 + ((i * 173) % 640),
      640 + ((i * 47) % 130),
      60 + ((i * 31) % 90),
      7,
      i % 2 ? '#ffd98a' : '#4fa0a8',
      'rx="4" opacity=".75"'
    )
  ) +
  // Fishing boat.
  shape('M380 690H620L584 750H420Z', '#d8483f') +
  box(450, 630, 84, 62, '#f1efe8') +
  box(466, 644, 22, 24, '#ffd98a') +
  box(498, 644, 22, 24, '#ffd98a') +
  line('M560 690V560M560 566L620 690', '#f1efe8', 6)
// Wide like a video, with the title where a square crop still shows it.
const harborLights: Art = {
  width: 1280,
  height: 752,
  body:
    `<g transform="translate(0 -130)">${harbor}</g>` +
    words(
      'HARBOR LIGHTS',
      640,
      704,
      62,
      '#fff',
      'text-anchor="middle" font-family="Bahnschrift" font-weight="300" letter-spacing="15"'
    ),
}

export const covers: Record<string, Art> = {
  'Amber Castle': amberCastle,
  'Harbor Lights': harborLights,
  'Low Tide Radio': lowTideRadio,
  'Misty Town': mistyTown,
  'Moonlit Garden': moonlitGarden,
  'Mountain Cabin': mountainCabin,
  'Night Bus Tapes': nightBusTapes,
  'Old Town Album': oldTown,
  'Paper Lanterns': paperLanterns,
  'Rainy Library': rainyLibrary,
  'Seaside Dusk': seasideDusk,
  'Spring Walk': springWalk,
  'Stardust Train': stardustTrain,
  'Tin Robot Diary': tinRobot,
}

// Key art for a card with a wide image.
export const wideArt: Record<string, Art> = {
  'Stardust Train': {
    width: 1200,
    height: 720,
    body:
      `<defs>${fade('sw', '#0a0a2a', '#2b1a66', '#7a3b9b', '#f07f8f')}</defs>` +
      box(0, 0, 1200, 720, 'url(#sw)') +
      stars(6, 90, 560) +
      `<g transform="translate(480 0)">${stars(8, 90, 560)}</g>` +
      `<g transform="translate(372 -150)">${planet}</g>` +
      `<g transform="translate(0 -590) scale(1.62)">${train}</g>` +
      words('STARDUST', 70, 190, 150, '#fff', 'font-family="Bahnschrift" font-weight="700"') +
      words(
        'TRAIN',
        76,
        290,
        84,
        '#ffcf7a',
        'font-family="Bahnschrift" font-weight="300" letter-spacing="30"'
      ),
  },
}

// A part of a cover in a frame, without its title: the inner pages show details of the same drawing.
const detail = (
  art: Art,
  x: number,
  y: number,
  w: number,
  h: number,
  zoom: number,
  turn: number
) => {
  const wide = art.width / zoom
  const tall = (wide * h) / w
  const left = ((art.width - wide) * ((turn * 37) % 100)) / 100
  const top = Math.max(0, (art.height - tall) * (0.2 + ((turn * 23) % 60) / 100))
  return `<svg x="${x}" y="${y}" width="${w}" height="${h}" viewBox="${left} ${top} ${wide} ${tall}" preserveAspectRatio="xMidYMid slice">${art.body.replace(/<text.*?<\/text>/g, '')}</svg>`
}

// Page `index` (from 1) of a book: grey panels on white paper.
export function bookPage(art: Art, index: number): Art {
  const rows = [
    [
      [40, 40, 640, 380],
      [40, 440, 310, 520],
      [370, 440, 310, 250],
      [370, 710, 310, 250],
    ],
    [
      [40, 40, 310, 300],
      [370, 40, 310, 300],
      [40, 360, 640, 600],
    ],
    [
      [40, 40, 400, 560],
      [460, 40, 220, 270],
      [460, 330, 220, 270],
      [40, 620, 640, 340],
    ],
  ][index % 3]
  return portrait(
    box(0, 0, 720, 1000, '#fbfaf6') +
      '<filter id="grey"><feColorMatrix type="saturate" values="0"/></filter><g filter="url(#grey)">' +
      rows
        .map(([x, y, w, h], i) =>
          detail(art, x, y, w, h, 1.5 + ((i + index) % 3) * 0.6, i + index * 3)
        )
        .join('') +
      '</g>' +
      rows
        .map(([x, y, w, h]) => box(x, y, w, h, 'none', 'stroke="#16181c" stroke-width="6"'))
        .join('')
  )
}

// Another picture of the same scene, for picture sets and game screenshots.
export const closeUp = (art: Art, index: number): Art => ({
  width: 1200,
  height: 800,
  body: detail(art, 0, 0, 1200, 800, 1 + (index % 4) * 0.45, index),
})

export async function renderSvg(items: { art: Art; file: string }[]) {
  const browser = await chromium.launch({ channel: 'msedge' })
  try {
    const page = await browser.newPage()
    for (const { art, file } of items) {
      const { width, height, body } = art
      await page.setViewportSize({ width, height })
      await page.setContent(
        '<!doctype html><style>html,body{margin:0;overflow:hidden}svg{display:block}</style>' +
          `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`
      )
      await page.screenshot({ path: file })
    }
  } finally {
    await browser.close()
  }
}
