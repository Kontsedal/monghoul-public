---
title: "How to: preferences, commands, theme tokens, modals and tab types"
type: guide
covers:
  - src/sidecar/workspace/workspace.ts @5c891b0b3497
  - src/sidecar/workspace/uiState/uiStateRepository.ts @92be5388dc88
  - src/sidecar/workspace/uiState/uiStateModel.ts @4b261a633be5
  - src/sidecar/platform/storage/appStateTables.ts @5f91d9b7d530
  - src/renderer/data/queries/uiState.ts @f8e85e580c1b
  - src/renderer/workspace/settings/preferenceCopy.ts @c882650b9a0e
  - src/renderer/features/appMenuDrawer/appMenuDrawer.controller.ts @8b0ab646b99e
  - src/renderer/features/appMenuDrawer/appMenuDrawer.bridge.ts @846783e91e71
  - src/renderer/features/appMenuDrawer/components/generalSettings.tsx @336629383509
  - src/renderer/keybindings/types.ts @ba7f2000cefd
  - src/renderer/keybindings/commands.ts @4dafd886d038
  - src/renderer/keybindings/useKeybindings.ts @e45228967249
  - src/renderer/hooks/useGlobalCommands.ts @a5d6e380ad72
  - src/renderer/features/commandPalette/commandPalette.commands.ts @92b5d6fb9c5d
  - src/renderer/keybindings/__tests__/commands.client.test.ts @a3e6d99af34b
  - src/shared/theme/types.ts @c7cd8e3fb28d
  - src/renderer/theme/palette.ts @91de096877ab
  - src/renderer/theme/resolver.ts @a213e5cf8257
  - src/renderer/theme/adjustments.ts @78a642b96dee
  - src/renderer/assets/base.css @ad12ebade28e
  - src/renderer/assets/main.css @1579cf4fa804
  - scripts/checks/token-lint.ts @5a26e7022037
  - src/renderer/workspace/modals/modalProps.ts @23534720cb93
  - src/renderer/workspace/modals/controllerCatalog.ts @401e754777d3
  - src/renderer/workspace/modals/registry.tsx @9106713514fe
  - src/renderer/features/modals/collection/createCollectionModal/index.tsx @b88225707343
  - tests/rules/renderer/modalStoryCoverage.client.test.ts @97f40576165f
  - src/shared/tabTypes.ts @35526dfe2245
  - src/renderer/workspace/surfaces/providerRegistry.ts @a6a82540a16f
  - src/renderer/workspace/surfaces/surfacePresentation.tsx @b6506ecb4e44
  - src/renderer/components/tabs/tabIcons.ts @3544e1da79a6
edges:
  - {type: part-of, target: how-to.md}
  - {type: uses, target: client-architecture.md}
  - {type: uses, target: ../flows/palette-commands-and-keys.md}
  - {type: uses, target: ../modules/theme.md}
  - {type: uses, target: modal-conventions.md}
  - {type: uses, target: ../pitfalls/tab-check-constraint-rebuild.md}
last_verified: 2026-12-23
confidence: high
---
# How to: preferences, commands, theme tokens, modals and tab types

Recipes for a change that a user sees in the window. The other recipes are on [how-to](how-to.md).

The trap: each of these is a row in several lists. Some lists fail the typecheck when a row is
missing, and some fail nothing. Each recipe says which.

## A preference

1. Add a column to `ui_state` in `src/sidecar/platform/storage/appStateTables.ts`, with its default:
   see [a store column](how-to-sidecar.md#a-store-column). A plain on or off switch can use the
   key-value table instead, as `OFFERS_OFF_KEY` in `src/sidecar/databaseMap/scan/scanOffer.ts` does.
2. Add the get and the set to `uiStateRepository.ts` and `uiStateModel.ts` in
   `src/sidecar/workspace/uiState/`. The get answers the default for a missing value.
3. Add both routes to `createUIStateRouter` in `src/sidecar/workspace/workspace.ts`. The set calls
   `track(preferenceChange(…))`.
4. Add the query to `src/renderer/data/queries/uiState.ts`, and an answer for its route to
   `.storybook/fixtures/index.ts`.
5. Add the label and the hint to `PREFERENCE_COPY` in `src/renderer/workspace/settings/preferenceCopy.ts`.
6. Add the row in `src/renderer/features/appMenuDrawer/`: the state and the write in
   `appMenuDrawer.controller.ts`, the field in `appMenuDrawer.types.ts`, the value in
   `appMenuDrawer.bridge.ts`, and the control in `components/generalSettings.tsx`. A setting of one
   engine goes in that engine's section.
7. Add the row to section 19.4 of `FEATURES.md`.

**The trap.** Another reader of the setting keeps the old value until the write invalidates its
query. Another window learns of the change only through a `uiState:*` event: see
[a tRPC procedure](how-to-sidecar.md#a-trpc-procedure-end-to-end). In the bridge, the value also goes in
the dependency list of the memo, or the row does not redraw.

**What fails.** `src/sidecar/workspace/uiState/__tests__/uiStateWriters.unit.test.ts` fails when other
code writes `ui_state`. The typecheck fails without the field in the types. No check finds a
missing invalidate or event.

**Tests to copy.** `src/renderer/features/appMenuDrawer/__tests__/appMenuDrawer.controller.client.test.ts`,
`src/renderer/workspace/settings/__tests__/preferenceCopy.client.test.ts` and
`tests/integration/routers/workspace/uiState.integration.test.ts`.

**Detail.** [client-architecture](client-architecture.md) for the controller, the bridge and the view.

## A command and its shortcut

1. Add the ID to `CommandId` in `src/renderer/keybindings/types.ts`.
2. Add the entry to `COMMANDS` in `src/renderer/keybindings/commands.ts`: the title, the category,
   `defaultKeys` such as `mod+shift+KeyM`, and `when` or `notWhen` for the place it works in.
3. Register the handler with `useCommand` (`useKeybindings.ts`) in the view that owns the action.
   An action of the whole window goes in `src/renderer/hooks/useGlobalCommands.ts`. A detached window
   registers its own set in `src/renderer/detachedWindow.tsx`.
4. Return `false` from the handler when it has nothing to act on. Then the key goes on to the next handler.
5. Add the row to section 18.3 of `FEATURES.md`.

The palette lists the command while a handler is registered, unless the ID is in `HIDDEN` in
`src/renderer/features/commandPalette/commandPalette.commands.ts`. The Keyboard Shortcuts window reads
`COMMANDS`. Neither needs an edit.

**The trap.** The app hears a key before Monaco does. So a global command takes its chord away from
the editor, and no check says so, because the conflict test knows only `COMMANDS`. Look for the chord in
Monaco's own keys first. To leave it to the editor, set `notWhen: ['editor']`.

**What fails.** `src/renderer/keybindings/__tests__/commands.client.test.ts` fails when two commands
share a default chord on Windows or macOS. It also fails for a command with no default key that is not in
its `unbound` set.

**Tests to copy.** `src/renderer/hooks/__tests__/useGlobalCommands.client.test.ts` and
`src/renderer/features/commandPalette/__tests__/commandPalette.commands.client.test.ts`.

**Detail.** [palette-commands-and-keys](../flows/palette-commands-and-keys.md).

## A theme token

First look for a token that already has the meaning: the list is `ThemeColors` in
`src/shared/theme/types.ts`. To add one:

1. Add the key to `ThemeColors` in `src/shared/theme/types.ts`, and to its group in `COLOR_GROUPS`.
   The theme editor draws its colour rows from `COLOR_GROUPS`.
2. Derive its colour in `derivePaletteColors` in `src/renderer/theme/palette.ts`.
3. Set `--color-<token>` in `themeToCSSVariables` in `src/renderer/theme/resolver.ts`. For a theme that
   does not name the token, fall back to that theme's nearest token, as `--color-highlight` falls
   back to `warning`.
4. Add the key to `validateTheme` in the same file.
5. For a Tailwind class such as `bg-<token>`, add the default and the `--mg-<token>` line to
   `src/renderer/assets/base.css`, and a line to `@theme inline` in `src/renderer/assets/main.css`.
   Without a class, a component reads `var(--color-<token>)`.
6. If text is drawn in the colour, add the key to `INK_KEYS` in `src/renderer/theme/adjustments.ts`.
7. Describe the token in `src/sidecar/mcp/tools/workspace/themeSchemaDoc.ts`, so an assistant
   can set it.

**The trap.** `validateTheme` keeps only the keys it names. A token that is not there works in the
built-in themes and is lost from an imported one, with no error.

**What fails.** `tests/rules/renderer/themeContrast.client.test.ts` measures the contrast of each
built-in theme, but only for the pairs it names. Add yours.

**Test to copy.** `src/renderer/theme/__tests__/highlightToken.client.test.ts`.

**Detail.** [theme](../modules/theme.md).

### When `lint:tokens` fails

The line gives the file, the rule and the text. Change the code, not the list of exceptions.

| Rule | What to write instead |
|---|---|
| `raw-hex`, `inline-colour` | `var(--color-<token>)`, or the token's Tailwind class |
| `action-on-primary` | `bg-action` under `text-action-text`: the text is fitted to the action fill only |
| `z-index` | a `--z-*` step from `src/renderer/assets/main.css` |
| `caps-tracking` | plain case; only the listed section titles use capitals with tracking |
| `modal-font-size`, `css-font-size` | a named size, such as `text-sm` or `var(--font-size-base)`, so the text follows the app font |
| `stale allowance` | remove the exception: its file no longer needs it |

The exceptions are the lists at the top of `scripts/checks/token-lint.ts`, and most hold a reason. Add one
only for a colour that is data, or for a screen that draws before a theme loads.

## A modal

1. Add the ID and its props to `ModalPropsMap` in `src/renderer/workspace/modals/modalProps.ts`.
2. Make the folder in the group it belongs to under `src/renderer/features/modals/`. Copy
   `collection/createCollectionModal/`: a controller, and an `index.tsx` that attaches to it with
   `useModalApi`.
3. Add the controller to `MODAL_CONTROLLER_LOADERS` in
   `src/renderer/workspace/modals/controllerCatalog.ts`.
4. Add the view to `viewLoaders` in `src/renderer/workspace/modals/registry.tsx`, with the same ID.
5. Open it with `openModal('<id>', props)` from the bridge or the view of the opener.
6. Add a scene to `src/renderer/stories/modals.stories.tsx`, and look at it with `bun run shot '<story>'`.

**The trap.** The controller gets `modalId` from the modal system, beside the props that `openModal`
passed. So `modalId` is in the controller's props type and not in `ModalPropsMap`. See
[modal-id-from-context](../pitfalls/modal-id-from-context.md).

**What fails.** `src/renderer/workspace/modals/__tests__/modalCatalogWiring.client.test.ts` fails when
one of the two catalogs lacks the ID. `tests/rules/renderer/modalStoryCoverage.client.test.ts` fails when
no scene opens it.

**Test to copy.** `src/renderer/features/modals/collection/createCollectionModal/__tests__/createCollectionModal.controller.client.test.ts`.

**Detail.** [modal-conventions](modal-conventions.md) for the size, the footer and the forms.

## A tab type

1. Add the type at the end of `TAB_TYPES` in `src/shared/tabTypes.ts`, and its shape to the `Tab` types in
   `src/shared/types.ts`.
2. Add a stage that rebuilds the `tabs` table. Copy
   `src/sidecar/platform/storage/stages/redisTabType.ts`, and append it to `STAGES`.
3. Read and write the row: `tabRowDecoder.ts` and `tabRowEncoder.ts` in
   `src/sidecar/workspace/tabs/`, and a case in `src/sidecar/workspace/workspaceRowMapping.ts`.
4. Add the method that opens the tab to `src/sidecar/workspace/workspaceModel.ts` and its route. A MongoDB
   tab has its route in `src/sidecar/query/mongodbTabs.ts`.
5. Add the controller to `SHIPPED_SURFACES` in `src/renderer/workspace/surfaces/providerRegistry.ts`.
6. Add the view to `SURFACE_VIEWS` in `surfacePresentation.tsx` beside it, and a toolbar to
   `SURFACE_TOOLBARS` if it has one.
7. Add the icon to `TAB_ICON` in `src/renderer/components/tabs/tabIcons.ts`, and the badge to `TAB_BADGE`
   in `src/renderer/features/commandPalette/preview/commandPalette.preview.ts`.

**The trap.** SQLite cannot change a `CHECK`. Without the stage, the new tab saves on a new install and
fails to save for each user who upgrades.

**What fails.** `src/sidecar/platform/storage/__tests__/freshSchema.unit.test.ts` fails without the
stage. The typecheck fails without the view, the icon, the badge or the decoder's `TabDataParity` row.
`surfacePresentation.client.test.ts` in `src/renderer/workspace/surfaces/__tests__/` fails without the controller.
A type with no case in `workspaceRowMapping.ts` opens as a JSON viewer.

**Test to copy.** `src/renderer/workspace/surfaces/__tests__/providerRegistry.client.test.ts` for the
surface.

**Detail.** [tab-check-constraint-rebuild](../pitfalls/tab-check-constraint-rebuild.md) has each storage
step. [tab-conventions](tab-conventions.md) has the toolbar and the tab strip.
