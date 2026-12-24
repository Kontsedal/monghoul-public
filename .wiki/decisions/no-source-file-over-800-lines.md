---
title: No source file over 800 lines, and the seam is the point
type: decision
covers:
  - scripts/checks/file-size-lint.ts @1de54d73475e
  - scripts/checks/function-size-lint.ts @98e85cd138bc
  - package.json @6f46cb897c4e
  - .github/workflows/ci.yml @16ad9550b025
  - AGENTS.md @e742ac8bd11b
  - src/renderer/features/themeEditor/themeEditorPanel.draft.ts @bb2eeb5a26db
edges:
  - {type: related, target: gates-cover-the-whole-repo.md}
  - {type: related, target: ../guides/client-architecture.md}
  - {type: documented-in, target: ../guides/code-smells.md}
last_verified: 2026-12-24
confidence: high
---

# No source file over 800 lines, and the seam is the point

`bun run lint:filesize` caps `.ts`, `.tsx` and `.rs` files under `src/`, `scripts/`,
`src-tauri/src/` and `.storybook/` at 800 lines. It is a CI step. Read this page when it fails, or
before you split a file.

## Why a line count, when a line count is a bad measure

A line count is a bad measure: 800 lines of a flat lookup table are fine, and 300 lines of tangled
control flow are not. It is enforced because it catches a failure that a review does not.

A file does not become unreadable in the commit that makes it unreadable. It gets there eighty
lines at a time, and each of those commits is reasonable on its own: a new case, a new handler, one
more branch on a switch. Nothing measures the total, so no reviewer sees a diff worth objecting to.

The number does not judge the file. It asks you to decide on a split now, while you know the code.

## Split on a seam, not at line 800

A file cut at the line count to quiet the gate is worse than the long one, because it adds a
boundary and an import and nothing else. Split on a seam that exists:

| Seam | Example |
|---|---|
| Pure algebra out of an I/O class | `layoutTree.ts` — the split/close/resize tree arithmetic, testable with no repository |
| Row mapping out of a repository | `connectionSerialization.ts`, `workspaceRowMapping.ts` |
| A cache with a different lifetime | `mongoCatalogRepository.ts` — the browsed namespace is a mirror, safe to throw away; connections are not |
| Procedures by target type | `collectionAdmin.ts` / `indexProcedures.ts`, merged back into the same tRPC namespace |
| Contract away from state machine | `approvalContract.ts` — many modules need the types, not the broker |
| A decision tree that is not React | `queryCompletions.ts`, `stageCompletions.ts` |
| A menu that is a function of what is under the pointer | `tableContextMenu.tsx` and `treeContextMenu.tsx` (the rows are data in `resultViewer.menuSections.ts`) |
| DOM-bound behaviour as a hook | `useTableKeyboard.ts`, `useTableColumnSizing.ts`, `useTableSearchNavigation.ts` |
| One branch of a tabbed modal | `connectionModal.generalTab.tsx` and its two siblings |

Do not take a split that makes a runtime import cycle:

- `ArrayConfigEditor` renders `FieldNodeRow`, which renders `ArrayConfigEditor`. So the array editor
  stays beside the row, and only the scalar editor moves (`generateDataModal.valueEditors.tsx`).
- `CardShell` and `getCardPosition` live in `previewCardShell.tsx`, which both
  `collectionPreviewCard.tsx` and the index cards import. In the card file, which re-exports the
  index cards, the two would import each other.

## No function over 300 lines

`bun run lint:functionsize` holds a function to 300 lines, blank lines and comments aside. It is a CI
step. A script does it because Biome's `noExcessiveLinesPerFunction` misses most lines of JSX. A
component, a controller or a factory is one function, so a file under 800 lines can still be one long
body that nobody can read in parts. Split it on the same seams:

- Give each part its own `create…` function that takes the signals and calls it needs as named
  inputs. `createThemeDraft` in `themeEditorPanel.draft.ts` is one.
- Call the parts where their code stood. In a controller the order of effects and dispose handlers is
  behaviour, and in a component the order of hooks is too.
- Add no `await` between a check and the act it guards. A part that was synchronous stays so.

Tests and stories are free, for the reasons below. `EXEMPT` in the script names the one exempt
function: `createTables` in `schemaSql.ts`, which is a single SQL text. An entry that no longer
matches a long function reports itself.

## What is out of scope, and why

These, because for them length is not a sign of a problem:

- **`tests/` and every `__tests__` folder** — a suite grows one case at a time, and a reader wants a
  subject's cases in one place.
- **Markdown** — `FEATURES.md` and `docs/features/` are read from outside this repo and are supposed to be long. A
  wiki page has its own limit: `bun run wiki:lint` lists a page over 40 KB.
- **`*.stories.tsx`** — one export per visual case, no branching. Length tracks coverage.
- **Flat data tables** — `EXEMPT` in the script, each entry with a written reason. The script
  re-checks them, so an exemption whose file is gone or is under the limit reports itself.

## What a split costs elsewhere

- The type-only cycle baseline counts modules in a ring. Splitting one ring member into six raises
  the count with no new coupling.
- A split can move code out of a file that a wiki page covers. Run `bun run wiki:for -- <path>` and
  `bun run wiki:lint`, and update the citations.
