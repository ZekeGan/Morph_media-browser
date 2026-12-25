# M:orph brand assets

M:orph is the product name; **Media Browser** is the subtitle and **The same collection, shown a different way.** is the tagline. The package is named `morph` (product name "Morph" for file names, because a colon cannot be used in them). Managed folders store portable data in a hidden `.morph` directory and app data lives in `%APPDATA%\morph` (R-587; legacy `.media-viewer` paths are read and migrated automatically, while internal JSON `kind` identifiers keep `media-viewer.*` for format compatibility). The name and artwork follow the name and logo terms in [LICENSE](../../LICENSE).

## The mark

A blocky **M** with the **colon** set in its notch (the colon is the "key : value" pair and the morph). One colour only; it never gets a gradient, shadow or outline.

| File | Use |
| --- | --- |
| `morph-mark-light.svg` | Dark ink on a light background (README, documents) |
| `morph-mark-dark.svg` | Light ink on a dark background |
| `morph-wordmark-light.svg` | The whole name, dark ink on a light background |
| `morph-wordmark-dark.svg` | The whole name, light ink on a dark background |
| `morph-icon.svg` | Square app icon, 48 px and larger |
| `morph-icon-small.svg` | Square app icon for 16 to 32 px: bigger M, bigger colon squares, no outline |

In the app the mark is drawn by `src/ui/common/BrandMark.tsx` with the surrounding text colour (`currentColor`), so it follows all three themes. The app icon is always the same near-black tile with a white mark, so the Windows taskbar looks the same whatever the theme.

## The wordmark

The whole name as one drawing: the mark is the M, followed by ":orph" in letters of the same blocks, stepped corners and small rounded squares. Use it where the name is shown large, such as a banner or a title page. Do not set ":orph" in a font next to the mark, and do not write "M:orph" beside the wordmark as well. Lines next to it are set in Bahnschrift SemiBold.

## Rules

- Keep clear space of at least one colon-square (about 1/7 of the mark's width) on every side.
- Minimum size: 16 px tall for the bare mark, 24 px for the wordmark, 16 px for the icon tile (use the small icon drawing).
- Do not recolour with theme accents, stretch, rotate, outline or put it on busy pictures.

## Store pictures

| File | Use |
| --- | --- |
| `store/itch-banner.png` | Banner of the itch.io page and at the top of the READMEs (1920 × 600, shown about 960 wide) |
| `store/itch-cover.png` | Cover in itch.io lists (1260 × 1000, twice the recommended 630 × 500) |

They are made of real pieces of the program's window showing the generated sample works: a card layout for each kind of work (book, album, game, video), and the tree with its nodes drawn as cards, with and without a picture (`tests/support/demo-layouts.ts`). After `pnpm tauri:build`, draw them again with:

```bash
pnpm shot:docs store
```

## Regenerating the icons

`src-tauri/icons/icon.ico` (16, 24, 32, 48, 64, 128, 256 px), `icon.png` (512 px) and the `<size>x<size>.png` files next to them are rendered from the two icon SVGs:

```bash
node scripts/render-icons.mjs
```

Microsoft Edge draws the SVGs. `src-tauri/tauri.conf.json` names the icon for the program and the installer.
