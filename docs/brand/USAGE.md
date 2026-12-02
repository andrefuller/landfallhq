# landfall HQ — logo usage (one page)

**The mark:** the Planted L. The pole and the ground form an L; a swallowtail flag flies from the pole. Landfall, claimed.
Built on a 256 grid: stroke 32, flag 84 × 56, notch 28 at 45°, flag hung 16 below the pole top.

## Files
| Use | File |
|---|---|
| Mark, light backgrounds | `symbol.svg` (navy L, deep-sky flag) |
| Mark, dark backgrounds | `symbol-dark.svg` (off-white L, sky flag) |
| One colour | `symbol-black.svg`, `variants/symbol-white.svg`, `variants/symbol-mono-0e1b2b.svg` |
| 16–48 px only | `symbol-small.svg` (the planted l's proportions, heavier: stroke 34, height 216) |
| Lockups | `lockup-horizontal(-dark).svg` (the planted l, then HQ; the app's lockup), `lockup-stacked(-dark).svg` (HQ on a second line, right-aligned under the last l); see "Planted l" below; one colour in `variants/` |
| App icon masters | `app-icon.svg` (iOS / PWA, full bleed), `app-icon-maskable.svg` (Android safe zone): the planted l "landfall" on navy |
| Browser-tab icon | `favicon.svg`: the small cut on a rounded navy tile; `icon-mono.svg`: the small cut in one colour |

## Colour
| Name | HEX | RGB | Use |
|---|---|---|---|
| Navy | `#0E1B2B` | 14, 27, 43 | the L on light; app icon tile |
| Deep sky | `#0284C7` | 2, 132, 199 | flag and "HQ" on light (the app's light accent) |
| Sky | `#7DD3FC` | 125, 211, 252 | flag and "HQ" on dark / on the tile |
| Paper | `#F1F5F9` | 241, 245, 249 | the L on dark |

Never use the light sky (`#7DD3FC`) flag on white: it fails contrast. One-colour versions use navy, black or white only.

## Wordmark
"landfall" and "HQ" both in Plus Jakarta Sans SemiBold (600) at the same size, on the same baseline. HQ is set tight
against the last l, with no space, and takes the flag's colour (deep sky on light, sky on dark), so the lockup has two
colours: the word, and the flag with HQ. Outlined in the files (no font needed). The Q's tail drops 10.8 below the
baseline on the word's grid; the lockups leave room for it.
Plus Jakarta Sans is under the SIL Open Font License, which allows logo use.

## Planted l (both lockups)
In both lockups, and in the app (header, sidebar, login), the mark becomes the first l of the word, with no separate mark. The pole is the font's l stem (13.5 on the word's grid, where an ascender is 90.84), raised to 104 so the flag clears the a. The foot is 3.9 strokes long (52.65), as in the mark, and the rest of the word moves right by the same amount. The flag keeps the mark's proportions to the stroke: 35.44 × 23.63, notch 11.81, hung 6.75 below the top. At a glance it reads "Landfall" with a capital L, which is intended. The stacked lockup uses the same word, with "HQ" at the word's size on a second line (baseline 110 below), right-aligned under the last l.

## Clear space and sizes
- Clear space on every side: the flag's height (56 on the 256 grid; ~22 % of the mark's height).
- Minimum: mark 16 px (use `symbol-small.svg` at 16–48 px); horizontal lockup 135 px wide; stacked 110 px wide.
- Lockup ratios are fixed: the flagged l stands a little taller than the word's other ascenders (104 against 90.84), and HQ matches the word; don't rescale parts.

## Don't
- Don't recolour the L and flag apart from the pairs above, add gradients, shadows or outlines.
- Don't separate the flag from the pole, rotate the mark, or swap the swallowtail for another flag.
- Don't set "landfall HQ" in another font, or place the mark on busy photos without a solid tile.
- Don't round the iOS icon's corners yourself: iOS does it (the master is full bleed).

## Install in the app (public/icons)
`pnpm icons` builds `public/icons/` from `app-icon.svg`, `app-icon-maskable.svg`, `favicon.svg` and `icon-mono.svg`:
`apple-touch-icon.png` (180, opaque), `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `favicon-16/32/48.png`,
`favicon.ico` (16, 32, 48), and copies of `favicon.svg` and `icon-mono.svg`. `index.html` and `manifest.webmanifest`
point at these names.

## Tests run
svg_audit: symbol 100/100; favicon 100/100; small cut and one colour 99/100; app icons 98/100; lockups 88–89/100 (the only warning is the Q's tail, which the typeface draws at 58° rather than 60°; kept as drawn). Rendered and checked at 512, 256, 64,
32 and 16 px; on white, navy and the iOS rounded mask; Android circle mask inside the safe zone.
Not done: a trademark search (recommend one before any public use).

## In the app
The app header, sidebar and login show the planted l lockup (`src/web/components/brand/Wordmark.tsx`, outlined from Plus Jakarta Sans). The L and the word follow the text colour, and the flag and HQ use `--brand-flag`: deep sky `#0284C7` on light, sky `#7DD3FC` on dark. The home-screen icon in `public/icons/` is the planted l "landfall" on a navy (`#0E1B2B`) tile; the favicons and the collapsed sidebar use the small cut on a rounded navy tile. The moments use the planted l too: Landfall builds it on the shore (`src/web/features/moments/Landfall.tsx`), and Flag raised runs the small cut's flag up inside the Offer badge (`Flag.tsx`); see `docs/mockups/moments-planted-l.html`. `apple-touch-icon.png` is 180 px and fully opaque, as iOS needs. `pnpm icons` regenerates them from these SVGs. An iPhone keeps the old home-screen icon until the app is removed from the Home Screen and added again.
