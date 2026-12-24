---
title: The brand themes are fitted, not picked
type: decision
covers:
  - src/shared/theme/defaults.ts @cdb110871537
  - src/renderer/assets/base.css @ad12ebade28e
  - logo.svg @e07b14d9bb65
  - scripts/release/generate-icons.ts @1f1f779bdcc1
  - scripts/lib/release/pngToIco.ts @f9054c7444af
  - src-tauri/build.rs @1f48e28c1ab0
edges:
  - {type: related, target: ../pitfalls/a-hue-offset-cannot-know-the-hue-it-landed-on.md}
  - {type: related, target: ../modules/theme.md}
  - {type: related, target: ../guides/ui-guide.md}
  - {type: related, target: a-ported-palette-keeps-its-colours.md}
  - {type: tested-by, target: ../../tests/rules/renderer/themeContrast.client.test.ts}
last_verified: 2026-12-23
confidence: high
---

# The brand themes are fitted, not picked

Saturated 500-shade colours on a near-black ground shout unevenly, and two brand themes should look
like one product. So each colour of the brand themes has a computed lightness, not a picked one.

## The decision

Every colour in Monghoul Dark has a hue and a meaning, one saturation per group, and a lightness
solved to a target contrast:

| Group | Saturation | Target on `background` |
|---|---|---|
| brand (`primary`, `action`, `borderFocus`) | 62% | 7.09:1 |
| `secondary`, `accent` | 62% | 5.5:1 |
| status | 72%, `success` 66% | no single target |
| chart series | 58% | 6.5:1, which is 6:1 on `backgroundSecondary`; every series equal |
| BSON type labels | 55% | ~6:1 |
| JSON syntax, but not `null` | 50% | ~8:1 |
| index badge text, but not the grey size badge | 52% | 5.5:1 **on its own badge fill** |

A menu's danger row is error text on `backgroundTertiary`. So the status and brand colours of every
theme owe 4.5:1 there and on `hover`, not only on the two content surfaces. To fit a colour, keep
its hue and saturation and take the first lightness that clears.
`tests/rules/renderer/themeContrast.client.test.ts` holds the floors.

Two rules follow from that table.

**Equal contrast is the goal for a categorical scale.** No chart series is more important than
another, so none may shout or hide.

**Badge text is measured on the badge, not the page.** A fit against `background` misses the ratio on
the fill the text sits on.

## What was rejected

**Adopting the website's palette.** The design rule of monghoul.com is "the accent carries no hue,
it is graphite; colour is signal". That works because a marketing page has almost no state. This app
has many BSON types, many chart series, and IXSCAN against COLLSCAN in one table. Hue tells them
apart, and data without it is harder to read. The website's product screenshots stay dark, framed on
white.

**Desaturating wholesale.** [The UI guide](../guides/ui-guide.md) asks for one strong decision, and
this makes none. A muted green on near-black is the median dark IDE theme. Keep the hue and cut the
saturation and the *spread* instead.

**Re-mapping BSON type hues.** The purple-to-rose region is crowded, at `long` 239°, `uuid` 258°,
`boolean` 271°, `symbol` 292°, `binary` 330° and `array` 350°. Existing users know those colours,
and a change of saturation does not solve crowded hues. It is a known limit.

**Retoning the connection colours.** `components/colorPicker` and
`connectionModal.helpers.ts` offer saturated hues on purpose: a connection colour's job is to be a
distinguishable dot in the sidebar. `FEATURES.md` calls it a feature.

## The icon

`logo.svg` is the single source and carries the geometry. `scripts/release/generate-icons.ts` writes
`src-tauri/icons/`, which is what `tauri.conf.json` bundles, so one command owns every icon. A
generator that writes anywhere else changes nothing that ships.

- **Apple's macOS grid.** On a 1024 canvas the tile is 824x824, inset 100 on every side, and the
  glyph takes 70% of the tile's width. Bars that run to the tile edge read as clipped in the Dock
  beside any system icon. 60% reads as small on Windows, and at 75% the outer bars crowd the
  corners. The transform in `logo.svg` is derived
  from the fraction rather than typed, so moving it means re-deriving the scale AND the translate
  that centres the mark.
- **Flat, no glow.** A radial glow behind a mark is a pattern to avoid in [the UI
  guide](../guides/ui-guide.md) and by the website's own design rules.
- **A real `.icns`, with the 1024px frame.** `src-tauri/icons/icon.icns` is in `bundle.icon`, so
  Tauri ships it as the macOS icon. Without it Tauri builds an `.icns` from the PNGs, whose largest
  is 512px, and App Store Connect refuses the upload: "Missing required icon … 512pt x 512pt @2x"
  (error 90236). Run `bun run icons` on macOS: only macOS has `iconutil`, and elsewhere the script
  writes a 512px PNG under the name `icon.icns`.

**The first frame of `icon.ico` is the window icon.** `tauri-codegen`'s `CachedIcon::new_ico` takes
`icon_dir.entries()[0]`, decodes that one frame to RGBA and compiles it into the binary as
`default_window_icon`. Windows draws that single bitmap in the taskbar, the title bar and Alt-Tab,
at whatever size each asks for. So the frame order is a rendering decision: with a 16x16 frame
first, the taskbar blows it up and the icon is blurry. `ICO_FRAME_ORDER` sorts the frames largest
first, at a cost of 256x256x4 bytes of RGBA in the binary.

**The build sees an icon change only because `src-tauri/build.rs` declares
`cargo:rerun-if-changed=icons`.** `tauri_build::build()` declares it for `tauri.conf.json`,
`capabilities`, the sidecar binary and the bundled resources, and for none of the icons. Without the
line, a replaced icon leaves the crate fresh, and the executable keeps the old artwork.

**Windows draws an icon edge to edge.** There is no system inset in the taskbar, the title bar or
Alt-Tab, so the macOS grid is dead space there and the icon looks small and soft.
`generate-icons.ts` renders the Windows sizes from the 824x824 tile (`MAC_GRID_INSET_RATIO`), so
`icon.ico` paints every pixel at all seven sizes, and macOS and Linux keep the inset their platforms
expect. One source, two grids.

The website's graphite `logo.svg` and `favicon.svg` differ from this icon on purpose. Graphite suits
a tab on a white page under the site's own design rules. The green PNGs serve the
`Organization.logo` in JSON-LD and the apple-touch-icon, which represent the product.

## Related

-
  [pitfalls/a-hue-offset-cannot-know-the-hue-it-landed-on](../pitfalls/a-hue-offset-cannot-know-the-hue-it-landed-on.md)
  — why a palette is solved on its output and not on its offsets.
- [a-ported-palette-keeps-its-colours](a-ported-palette-keeps-its-colours.md) — the same fit applied
  to the other written themes, and the two it is not applied to.
- [modules/theme](../modules/theme.md) — the pipeline.
