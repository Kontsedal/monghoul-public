---
title: Biome's a11y rules: how to measure them, which suppressions are correct, and why a disabled control has no contrast bar
type: pitfall
covers:
  - biome.json @53e483deb57b
  - src/renderer/primitives/form/button/index.tsx @0321afd9b6d8
  - src/renderer/components/tree/index.tsx @5e62aeec4d92
  - src/renderer/features/modals/system/logsModal/list/logsModal.row.tsx @5e9d7d92fbd1
  - src/renderer/features/themeEditor/themeEditorPanel.view.tsx @709b2b39e608
  - src/renderer/components/tabs/sortableTab.tsx @e6012e346fa6
  - src/renderer/results/views/tableView/tableView.view.tsx @e00dd6b96a56
  - src/renderer/results/views/tableView/virtualRow.tsx @0dd09d809721
edges:
  - {type: related, target: native-html-vs-shared-primitives.md}
  - {type: documented-in, target: ../guides/ui-guide.md}
last_verified: 2026-12-23
confidence: high
---

# Biome's a11y rules: how to measure them, and which suppressions are correct

Biome is the linter, and its `a11y` rules check accessibility. Read this page before you suppress
one of them or count their findings. `biome.json` lists the rules that run, each at `error`. The
group has `preset: none`, so no other rule of the group runs, `noAutofocus` among them (see below).
The gate is `bun run lint:ci` reporting nothing.

## Measuring it

```sh
# The group total. --max-diagnostics is required: the default is 20.
bunx biome lint --only=a11y --max-diagnostics=1000 . | grep -c 'lint/a11y/'
```

Two traps give a wrong number:

- `--max-diagnostics` defaults to 20, and that is a display cap, not a count. Fixing the listed
  findings lets other rules' counts rise as the freed slots fill. `bun run lint` carries the same
  default, so it is a pass or fail instrument, never a counting one.
- `--only=a11y` bypasses `overrides` and `preset: none`. It reports the hits in test files that the
  gate ignores (`useButtonType` in stubs, and the interaction rules), and rules that are off, such
  as `noAutofocus`. So it over-reports against `bun run lint`.

Count elements rather than findings, because a `div` with an `onClick` trips three rules at once.

## The suppression families that are correct

A suppression here needs a reason saying why the rule is wrong at that site. In each of these
families the rule's suggested alternative is worse:

1. **A focusable `role="separator"` is a window-splitter widget.** It reports `aria-valuenow` and
   moves with the arrow keys. `useSemanticElements` suggests `<hr>`, a thematic break, which
   carries no value semantics and is not a control. Examples: the TreeView key column, the
   Logs and Snippets list and detail dividers, the document-preview drawer.
2. **`role="group"` inside a tree or a menu** is that pattern's own container for a set of
   children. The rule suggests `<fieldset>`, a form-grouping element with a legend.
3. **A decorative modal dimmer.** `role="presentation"` satisfies
   `noNoninteractiveElementInteractions` and `useKeyWithClickEvents` but NOT
   `noStaticElementInteractions`, which counts the element as static regardless — so
   click-outside-to-dismiss cannot be made clean, only stated. Key the dismissal off
   `e.target === e.currentTarget` instead of a `stopPropagation` on the dialog, which removes a
   finding rather than relocating it.
4. **A hover-only convenience over a keyboard-complete mechanism**. One case is submenu hover-open, because the menu's
   own ArrowRight/Enter/ArrowLeft/Escape are complete. Another is toast pause-on-hover, because a
   keyboard user is not hovering. A third is a sparkline's hover readout whose value is already in its
   `aria-label`.
5. **A container that owns the keyboard for a composite widget.** `aria-activedescendant` trees and
   virtualized grids move a cursor without focusing rows. So a handler on a row could never fire,
   and a `tabIndex` per row turns one tab stop into N. The two log lists are in this family:
   AI Activity is a `listbox` and Operation Logs a `tree`. `logsModal.row.tsx` carries the same two
   suppressions as `treeItem.tsx`, and `base.css` drops the container ring for a tree or a listbox
   with an active row.
6. **A `<summary>` with an `onClick`** (`primitives/layout/disclosure`).
   `noStaticElementInteractions` counts `<summary>` as static, and it is not: the HTML spec makes
   it the disclosure's own button. It is focusable with no `tabIndex`, activated by Enter and Space,
   announced with its expanded state. Biome's interactive-element allowlist does not include it.
   The rule's suggested fix breaks the element, because a `role` on a `<summary>` replaces the
   native disclosure semantics, which are the reason to use one.
7. **A region that delegates a shortcut for its subtree, portals included**
   (`themeEditorPanel.view.tsx`). The theme editor's `<section>` takes Ctrl+Z through a React
   `onKeyDown`, and `noNoninteractiveElementInteractions` flags it. The section never takes the
   focus and adds no interaction of its own. The handler reads the key as it bubbles from the
   focused control inside, and the colour picker's popup and a `Select` dropdown are portals into
   `document.body`. Only a React ancestor sees their events, because React events follow the React
   tree, so no element exists to move the handler to. A `window` listener with a DOM containment
   test was rejected, because it misses the portals.

## A virtualized grid on divs cannot satisfy `useSemanticElements`

`useSemanticElements` cannot be satisfied by ARIA roles in the result grids. It wants `<table>`,
`<tr>`, `<th>`, `<td>`, and:

- The CSS would tolerate that. `.tv-row` and `.tv-cell` set `display: flex`, so the table display
  modes never apply.
- The DOM will not. The virtualizer's absolutely positioned wrapper `<div>` sits between the
  rowgroup and the row it positions, and the HTML parser hoists a `<div>` out of a table. Real
  table elements need that wrapper merged into the row, plus a `<tr><td colspan>` for the inline
  expanded panel.

So `tableView.view.tsx`, `tableHeaderRow.tsx`, `results/grid/gridRow.tsx` and
`results/grid/resultGridShell.tsx` each carry one file-level
`// biome-ignore-all lint/a11y/useSemanticElements` with a reason. Use `biome-ignore-all` at the
top of a file when the whole file shares one reason.

`role="grid"`, `role="row"` and `role="columnheader"` need `tabIndex={-1}`, because
`useFocusableInteractive` treats those roles as interactive. `-1` satisfies it without adding tab
stops, which is what the activedescendant pattern wants.

## The blind spot that produces no finding: a role Biome cannot resolve

Every family above is a rule that fired and was answered. This one leaves nothing in the lint
output to review.

Biome resolves an element's role from the JSX it can parse. `SortableTab` spreads dnd-kit's
`attributes` onto the tab. So the role arrives through a spread, and the whole `a11y` group reads
the element as a plain `<button>` with no ARIA on it. This has two consequences:

- A rule that should fire does not. A `<button>` may not contain interactive content, yet a rename
  `<input>` inside the tab's button lints clean. The sign is a pile of `stopPropagation` calls on
  the child (click, mousedown and double click reaching the tab behind it). That is evidence of a
  nesting problem, and it is the only evidence this blind spot leaves.
- A rule that should not fire does. `aria-selected` on something Biome takes for a plain button
  is a failure, which is why `role="tab"` is written a second time as a literal after the spread.

The answer is an assertion, not a suppression.
`src/renderer/components/tabs/__tests__/tabs.client.test.tsx` pins that neither the rename box nor
the close ✕ is a descendant of the `role="tab"` element. Both live in slots that `Tabs` renders as
siblings of the button (`TabItem.trailing` and `TabItem.renaming`) for that reason.

So for any element assembled from a spread:

1. A clean `lint` means "Biome could not tell", not "the markup is valid".
2. State the structural rule as a test in the component's own suite. A rendered test cannot see
   layout, but it can see the DOM tree, and nesting is the DOM tree.

## Suppression syntax

- In a JS expression position (right after `return (`), a `// biome-ignore` line works, and
  consecutive lines suppress several rules.
- **In JSX children position, `//` is literal text.** Use `{/* biome-ignore lint/x: reason */}`.
  Getting this wrong produces `noCommentText` and `noVoidElementsWithChildren` errors that look
  unrelated.
- A suppression whose rule is currently OFF reports `suppressions/unused`, which is a warning and
  therefore a gate failure. Add suppressions in the same commit that enables the rule.

## `noAutofocus` is off

The sites that autofocus do it on the control the user opened, such as the aggregation stage
search, an inline value editor or the password prompt's one field. That is the behaviour the user
wants. Gating the rule would mean a suppression at every site for a rule that is wrong there.

## Contrast: a disabled control has no bar

Biome measures no contrast. The point belongs here because it is easy to cite a requirement that
does not exist.

WCAG 1.4.3 Contrast Minimum and 1.4.11 Non-text Contrast both exempt an inactive user
interface component, in the success criterion's own text. See
[1.4.3 Understanding](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html) and
[1.4.11 Understanding](https://www.w3.org/WAI/WCAG21/Understanding/non-text-contrast.html). A
disabled button's label has no ratio to fail. The ordinary bars apply again when the component
becomes operable.

So when a disabled control is unreadable, say that, and fix it for that reason. A disabled filled
`primary` button is one case: a user is asked to read Approve on an MCP approval card while it is
held inert. So the button drops its fill and keeps a readable label instead of fading
(`primitives/form/button/index.tsx`).

Citing a bar that does not apply invents work, such as darkening `--color-disabled` at every
`text-disabled` site.

An icon is not large text either. `text-lg` with `--color-foreground-tertiary` on an icon glyph is
a fine tint, not dim large text.
