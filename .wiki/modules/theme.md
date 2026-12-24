---
title: Theme system (src/renderer/theme/)
type: module
covers:
  - src/renderer/theme/
  - src/renderer/theme/palette.ts @91de096877ab
  - src/renderer/theme/colors.ts @0449f4990d32
  - src/renderer/theme/resolver.ts @a213e5cf8257
  - src/renderer/theme/monaco.ts @1b79d0347b84
  - src/renderer/theme/adjustments.ts @78a642b96dee
  - src/renderer/theme/styles.ts @f4634871f627
  - src/renderer/theme/generate.ts @c5360254833e
  - src/renderer/theme/colorMath.ts @efca81dd0d81
  - src/renderer/theme/sections.ts @51df7efe8d8f
  - src/renderer/theme/preview.ts @b9fb2d8e52ce
  - src/renderer/features/themeEditor/components/newThemeForm.tsx @12e38808ffdb
  - src/shared/theme/
  - src/sidecar/mcp/tools/workspace/themeTools.ts @e17182b47c01
edges:
  - {type: documented-in, target: ../guides/modal-conventions-layout.md}
  - {type: related, target: ../pitfalls/native-html-vs-shared-primitives.md}
  - {type: related, target: editor.md}
  - {type: related, target: ../pitfalls/monaco-paints-before-its-theme-and-its-tokenizer-exist.md}
last_verified: 2026-12-23
confidence: high
---

# Theme system (`src/renderer/theme/`)

The theme system is a derivation pipeline from a palette to colors, and not a flat lookup table. A
theme author picks a few seed colors. `palette.ts` derives the full theme from them with HSL math
and two contrast solvers.

The trap: HSL is not perceptually uniform, so a lightness step that works for one hue fails for
another. The solvers `fitLightness` and `fitToContrast` set every lightness against the surfaces
the color is painted on. Do not add a per-hue correction table.

## Where the code is

All files are under `src/renderer/theme/` unless a full path is given.

| File | What it holds |
|---|---|
| `palette.ts` | `derivePaletteColors` and `deriveChartColors`, the type colors, `fitGround` and `groundHolds`. `DARK_SEMANTICS` and `LIGHT_SEMANTICS` are defaults that the code fits, not emits as written. |
| `sections.ts` | `deriveSectionColors` (the result viewer and index badge tokens) and `reachableLadder`. |
| `colorMath.ts` | The HSL helpers, the perceptual wheel (`perceivedHue`, `hslHueForPerceivedHue`) and the solvers `fitLightness`, `fitToContrast` and `fitToFloors`. |
| `styles.ts` | `STYLE_RECIPES`, `withHighContrast`, `TEXT_FLOOR` and the picker rows. |
| `generate.ts` | Seed to theme for the New theme form: `buildThemeFromSeed` and the steps under it. |
| `adjustments.ts` | `applyThemeAdjustments` and `textContrastWarning`, for the editor's sliders. |
| `resolver.ts` | Resolves a theme name to palette and colors, sets the CSS variables on `:root`, runs `validateTheme`. |
| `monaco.ts` | `registerMonacoTheme`, `currentLineBackground`, `sqlTokenRules`, `monacoFontOptions`. |
| `mongoTypes.ts` | The type color tokens of MongoDB and PostgreSQL values. |
| `colors.ts` | Color parsing and conversion: `colorToRgba`, `rgbaToHex`, `isDarkColor`. |
| `preview.ts`, `context.tsx` | `previewColors` (the library card and footer strip draw a palette-only theme from it), and `ThemeProvider` with `useTheme()`. |
| `defaults.ts`, `types.ts` | Shims for `src/shared/theme/defaults.ts` and `src/shared/theme/types.ts`. |

`src/shared/theme/defaults.ts` holds the built-in themes: Monghoul Dark, Monghoul Light, Midnight
Ocean, Rose Pine, Nord Aurora, Ember Glow, Catppuccin Mocha, Sandstone, Arctic Light, Plum
Mist, Ink and Paper, and the `Default` fallback.

## The pipeline

```
Partial<ThemePalette>            seed colors: background, foreground, brand, brandAlt, neutral,
        |                        and optional error, warning, success, info
        v
derivePaletteColors(palette)     palette.ts
        |-- surface tones (shiftLightness and tintWithHue with the brand)
        |-- text tiers, fitted on all three surfaces
        |-- borders (slightly brand-tinted)
        |-- interaction colors (hover, active, selection, action, actionText)
        |-- type colors for MongoDB and PostgreSQL values, each fitted to the style's target
        |-- 12 chart series colors (deriveChartColors)
        '-- section colors (deriveSectionColors)
        v
Partial<ThemeColors>
        v
resolver.ts   sets the --color-* variables on :root
        v
monaco.ts     registers the Monaco theme from ThemeConfig.monaco
```

- Selection is the brand at the style's alpha, 18% in `balanced`. `mono` takes the foreground
  instead of the brand.
- `deriveMongoTypeColors` gives one color to each of the 24 `MONGO_TYPES`, by hue offset from the
  brand (string at 0, number at +210, date at +180, and so on).
- `interval` and `other` are PostgreSQL types. A theme saved before them takes its `date` and
  `symbol` color (`resolver.ts`). The SQL grid picks a token with `sqlTypeColor` in `providerCell.tsx`.
- `deriveChartColors` fits 12 hue offsets to one contrast: 6:1 dark and 4.5 light (`balanced`).

## The HSL helpers and the solvers

| Helper | What it does |
|---|---|
| `shiftLightness`, `tintWithHue`, `midpoint`, `colorAtHue` | Lightness shift, a hint of a source hue (brand-tinted surfaces), HSL interpolation, a color at HSL coordinates. |
| `contrastText(bg)` | Black or white by the WCAG ratio. |
| `fitLightness` | Walks lightness until the value clears a target contrast against the surfaces. |
| `fitToContrast(color, target, surfaces)` | Returns an existing color untouched when it clears the floor. Otherwise it moves lightness only, away from the surfaces, as far as the floor needs. |
| `fitToFloors` | One walk per color against every floor. Two chained `fitToContrast` calls choose their directions apart and undo each other near the light and dark line. |

- RGB lightness shifts give uneven brightness across hues, so the code uses HSL and solves the
  residual error. See
  [a-hue-offset-cannot-know-the-hue-it-landed-on](../pitfalls/a-hue-offset-cannot-know-the-hue-it-landed-on.md).
- The solvers work on channel bytes and not hex strings. They compute luminance from the bytes with
  a 256-entry table built on `relativeLuminance`'s own formula, so every result is byte-identical to
  the hex path. Keep them on bytes: hex strings make the theme suites several times slower.

## Generation styles

`ThemePalette.style` names one of five registers: `balanced`, `vibrant`, `soft`, `tonal`, `mono`.
`derivePaletteColors` derives under that style's recipe from `styles.ts`. A recipe decides hue and
saturation choices: saturation windows, surface steps, brand tints, JSON hue offsets and selection
alpha. The two solvers still decide every lightness, so the WCAG floors hold in every style.
`themeContrast.client.test.ts` sweeps the five styles over the four quadrant seeds.

- `balanced` is what an absent `palette.style` means. `palette.client.test.ts` pins that.
- `withHighContrast` moves targets and keeps the hues. Text and BSON types go to 7, and so do badge
  text and the edit focus ring. JSON goes to 7 to 7.5, and the border steps and the selection alpha
  grow. The charts keep their targets,
  because Mono's 12 greys that start at 4.5 on Dim land about 7 bytes apart. The tertiary surface
  keeps its 4.5 floor.
- `mono` replaces hue with contrast ladders. At zero saturation equal contrast is one grey. So the
  14 type slots cycle four contrast levels and each of the four JSON tokens takes one level. The 12
  chart series become an even lightness ladder above the floor. Ink and Paper are the precedent.
- The categorical wheels stay full in every chromatic style. An analogous span leaves twelve series
  about 8 perceptual degrees apart, which no one can tell apart.

## The text tiers are fitted

`derivePaletteColors` fits the text color, then the tertiary tier, then the secondary tier one ratio
point above it, on all three surfaces. `disabled` keeps the raw neutral. The sections take the
palette's own surfaces and fitted secondary text. `contrastText` picks black or white by the WCAG
ratio, because a luminance threshold picks white at 4.23:1 on a light violet.

A contrast test states only what it sweeps: a sweep that does not assert the text tiers passes a
tertiary tier at about 2:1. Add every new text-bearing color to `themeContrast.client.test.ts`.

## The New theme form and its live preview

`newThemeForm.tsx` collects a `ThemeSeed` for the controller. The brand is the only color up front. Base (Light, Dim, Dark, Black), the style tiles and High contrast come next. Accent,
Surfaces and Text sit behind More options, each on Auto until picked. `buildThemeFromSeed` is the
only build. The Generate button and the live preview both call it, so the user gets what they
judged.

The seed follows these rules:

1. Light or dark comes from the resolved background and not from `base`. A custom background moves
   `base` to `nearestBase(background)`, and Monaco's base comes from `isDarkColor`.
2. Each base is a solved relative luminance (0.94, 0.030, 0.0093, 0.0015), so every hue sits at one
   depth.
3. The palette stores the fitted foreground. The neutral is mixed from the text color, so a raw
   value that Regenerate lifts again would not give the same theme.
4. A default stays out of the palette. `harmony`, `temperature`, `highContrast` and `accent` are
   absent at their defaults, so an old palette and a new one read the same.
5. Harmony paints `accent` only. `secondary` is the primary button's hover, and a complementary JSON
   key has the same hex as Vibrant's string color.
6. A generated theme writes its own Monaco rules (`deriveMonacoRules`, 15 tokens). With `rules: []`
   the editor wears vs-dark's colors, and its comment green is about 3.9:1 on Dim. Regenerate
   rebuilds the rules and the base. The theme writes no current line, so `registerMonacoTheme`
   derives one.
7. The style tiles are `SegmentedGroup`'s `tiles` layout, because `segmentedGroup.client.test.tsx`
   allows one radio group in the renderer. A tile paints the JSON colors, which differ between
   styles. Each tile is its own exact theme from the deferred seed. A tile drawn on the chosen
   style's ground would show Soft on `#444444`, and Soft gives `#545454`.
8. A ground that cannot carry the theme moves before anything is fitted on it (`fitGround`). A mid
   grey cannot carry text, so no text fit can repair it.
   - It stays on its own side of the light and dark line. A nearest-lightness fit was rejected
     because it sends `#777777` dark under High contrast while Base says Light.
   - The test is the derivation itself, `groundHolds`: every text-bearing color at its floor, no two
     JSON colors within `APART_BYTES` (5) of each other, and no two chart series equal. A measure of the lightness room alone
     is wrong both ways. `hasAmpleRoom` is only a fast accept set far above any target.
   - It moves as little as it can: 2-point steps out, then half a point.
9. The temperature survives a custom background, so Custom color changes nothing until an edit. A
    grey brand is neutral (`isAchromatic`), because HSL gives a grey the hue 0, which is red.
10. Mono's ladders spread over the room there is (`reachableLadder`). Fixed rungs up to 9:1 would
    all land on one end grey on a tight ground.
11. A fit note is a fixed line. `FitLine` is one line in both states, so the form does not move
    between clicks.

The form paints its seed on the whole app while Live preview is checked (the default).
`themeEditorPanel.paint.ts` does the paint, under three rules:

1. A refine session owns the paint. While a draft is open the preview call does nothing, so the
   gallery can unmount after Generate has painted the draft.
2. Only a preview that is up can be taken down. An Apply switches the checkbox off, and the
   take-down that follows must not revert to the theme from before the apply.
3. The preview wears the active theme's id and name. A preview is colors and not an identity:
   `currentThemeId` draws the gallery's checkmark, and a delete compares against
   `deps.theme.current().id`. Monaco re-registers on the `currentTheme` object and not its id, so the
   editor still repaints.

The view derives nothing from `currentTheme` for this, because a paint moves it and a memoized
value over it would repaint on its own paint. The fonts come from the painter's baseline.

## Global adjustments

The Adjust section calls `applyThemeAdjustments(base, adj)` with four absolute values: hue shift,
saturation scale, lightness shift, and a contrast spread anchored on the background's lightness.
The transform is pure over every color a theme holds: `colors` (types, charts and sections
included), the `palette` seed except its `PALETTE_WORD_KEYS`, and `monaco.custom` in its hash-less
rule form.

1. It does not compound. It runs over a snapshot, `gesture.base`. The slider handlers are in
   `themeEditorPanel.adjust.ts`. A manual field edit commits the sliders: the edited theme becomes
   the new base and the sliders return to zero. The draft, its undo steps and `sessionBase` are in
   `themeEditorPanel.draft.ts`.
2. Hue and saturation are re-fitted. Lightness and contrast are not. A rotation changes perceived
   lightness, so every ink token is re-fitted with `fitToContrast` to the ratio the original color
   had. The lightness and contrast sliders ask to move lightness, so the editor shows the live floor
   warning from `textContrastWarning` and does not fight the drag. Badge text is fitted against its
   own fill. A translucent fill (`uniqueBadgeBackground`, the brand at 15% alpha) is composited over
   the background first, because `contrastRatio` ignores alpha (`seenFill`).
3. The results are baked. Slider values live only in the editing session, and Save writes ordinary
   colors. The gallery swatches, Monaco, the contrast test and exported JSON read `theme.colors`
   with no knowledge of the sliders. `ThemeConfig` has no field for them.

## Validation and imported themes

- `validateTheme` (`resolver.ts`) whitelists color groups explicitly. A new `ThemeConfig` field must
  be added there, or an import strips it. Without its `chartColors` entry, an imported theme loses
  its chart series.
- A core color that a theme does not name comes from its palette. `validateTheme` fills `primary`,
  `secondary`, `background` and `foreground` from `derivePaletteColors(palette)`, and uses the
  default theme only when there is no palette. `resolveThemeColors` lets an explicit color beat a
  derived one, so a default-theme fill would paint over a palette.
- MCP `theme_create` stores only the core colors that its caller names beside a palette
  (`createdThemeConfig` in `src/sidecar/mcp/tools/workspace/themeTools.ts`). The editor's `editor.background` and
  `editor.foreground` follow the same rule.
- The editor `base` follows the ground the theme shows: `vs` for a light background or palette
  background, and `vs-dark` otherwise (`isDarkColorText`). It reads the color with `parseCssColor`
  (`src/shared/theme/colorParse.ts`): hex, the comma forms of `rgb()` and `hsl()`, and the 148 CSS
  named colors. A color it cannot read counts as dark.
- `src/sidecar/themes/themes.ts` is the `themes` router. `themes.getById` is not a route.
  `themes.getActive` uses `ThemesModel.getById`. `ThemesModel` writes the active theme through
  `UIStateModel.setActiveThemeId`, and `ThemesRepository.getActiveThemeId` reads it.

## The refine step's colour filter and recent colors

- A search above the color fields matches a field's token name, its shown label or its value
  (`matchesColorQuery` in `features/themeEditor/themeEditorPanel.colorFilter.ts`). A whole color
  also matches the same color in another form, so `#abc` finds `#AABBCC` (`parseCssColor`).
- Modified reads `modifiedColorFields`, a computed over the session's start (`sessionBase`, the
  theme Revert restores) and the draft. It compares parsed colors too.
- While a filter is on, `RefineTheme` shows only the color sections with a match. Typography, Adjust
  and Regenerate are hidden. The field the user drags or types in stays in the list until that ends
  (`onActiveChange`).
- The picker's recent row reads `recentColors` (`themeEditorPanel.recent.ts`): the last eight colors
  set on any field, kept in the controller for the app session and not saved. Every `ColorInput`
  takes the list as a required prop (`RecentColorProps`). Escape in the picker puts back the color
  from before it opened. A blur records the color the field committed.

## The library operations and the apply Undo

Apply, Duplicate and the card menu's Delete live in `themeEditorPanel.library.ts`. A gallery apply
shows a "Theme applied" toast with an Undo under the key `theme-apply`, so the next apply replaces
it. The Undo checks every condition before any paint or write: no refine session started since the
apply (`endUndo`, which also takes the toast down). It also checks that the applied theme is still
the painter's baseline. The sidecar checks the rest in one step. `themes.setActiveIf` activates the previous theme
only while the applied one is still active and the previous one still exists. `ThemesModel` runs its
active-theme writes one after another.

## Monaco and the lifecycle

- App mount: `ThemeProvider` reads the active theme and hands it to the resolver. The resolver runs
  `derivePaletteColors(palette)` and sets the `--color-*` variables on `:root`.
- With no active theme stored, `ThemeProvider` takes Monghoul Dark or Monghoul Light from the
  system's color scheme and saves that choice one time.
- A theme change calls the `themes.setActive` mutation. `theme:changed` is its telemetry event, and
  not a signal that the window listens to.
- A live font edit fires `events.themeEditorFontChanged`. `useMonacoEditor` listens and updates the
  font with no remount. A live color edit reaches Monaco through `currentTheme`.
- `monaco.ts` derives the current line (`currentLineBackground`, halfway from `--color-background` to
  `--color-background-secondary`) when a theme sets none or sets the toolbar's ground. It writes into
  a copy of the theme's `monaco.custom.colors`, so a built-in's module object keeps no derived band.
- `sqlTokenRules` adds a `.sql` rule for `string`, `operator`, `predefined` (the function color),
  `keyword`, `number` and `comment` from the theme's generic rule. Monaco's base themes write
  `string.sql`, `operator.sql` and `predefined.sql`, and a longer token wins. Without the rules a SQL
  string is red where a MongoDB string has the theme's string color.
- `registerMonacoTheme` is synchronous and must stay so. `@monaco-editor/react` creates the editor and
  asks Monaco for the theme by name in one block. Monaco answers an unknown name with its light
  built-in, so a theme defined one microtask late is a white flash. See
  [monaco-paints-before-its-theme-and-its-tokenizer-exist](../pitfalls/monaco-paints-before-its-theme-and-its-tokenizer-exist.md).
- `MonacoConfig.source` allows `'preset'`, but no code produces it and `monaco-themes` is not a
  dependency. All built-in themes are `source: 'custom'`.

## How to change the common things

- **Change how a color is derived.** Edit `derivePaletteColors` or a recipe in `styles.ts`, and
  run `themeContrast.client.test.ts`.
- **Add a built-in theme.** Add a full `ThemeConfig` to `src/shared/theme/defaults.ts` and to its
  `BUILT_IN_THEMES` list. `themeContrast.client.test.ts` then measures it.
- **Add a theme token.** Add a seed to `ThemePalette`, or a derived token to `ThemeColors`, in
  `src/shared/theme/types.ts`. Derive it in `derivePaletteColors`. Register an applied token in
  `themeToCSSVariables` and in `validateTheme`, both in `resolver.ts`. Register a Monaco token in `monaco.ts`.
  `validateTheme` drops a color it does not name. The steps are in
  [how-to-renderer](../guides/how-to-renderer.md#a-theme-token). A component reads `var(--color-<token>)`, never a
  hard-coded hex.
- **Add a field to `ThemeConfig`.** Add it to `src/shared/theme/types.ts` and to the whitelist in
  `validateTheme`.

## Related

- [the-brand-themes-are-fitted-not-picked](../decisions/the-brand-themes-are-fitted-not-picked.md): the two Monghoul themes.
- [a-hue-offset-cannot-know-the-hue-it-landed-on](../pitfalls/a-hue-offset-cannot-know-the-hue-it-landed-on.md): why a solve replaced the compensation table.
- [editor](editor.md): consumes `monaco.ts` for editor coloring.
- [native-html-vs-shared-primitives](../pitfalls/native-html-vs-shared-primitives.md): native controls bypass the theme.
- "Theming" in [modal-conventions-layout](../guides/modal-conventions-layout.md): the CSS variable
  table that primitives and modals read.
