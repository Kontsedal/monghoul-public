---
title: The connection form's tree select (what the connection tree shows)
type: module
covers:
  - src/renderer/features/modals/system/connectionModal/treeFilter/
  - src/renderer/features/modals/system/connectionModal/mongodb/connectionModal.everyDatabase.tsx @9c1961aac025
  - src/renderer/features/modals/system/connectionModal/sql/sqlForm.tree.ts @b10cd976c868
  - src/shared/tree/treeChildFilters.ts @a03c864c102b
edges:
  - {type: uses, target: sidebar.md}
  - {type: related, target: sidebar-sql-tree.md}
  - {type: related, target: postgresql-connections.md}
  - {type: tested-by, target: ../../src/renderer/features/modals/system/connectionModal/treeFilter/__tests__/treeFilter.editor.client.test.ts}
last_verified: 2026-12-22
confidence: high
---

# The connection form's tree select

The connection form's "What the Tree Shows" section edits a connection's tree filter
(`@shared/tree/treeChildFilters`) as one checkbox tree. It decides which databases, schemas and
collections the sidebar shows for that connection. MongoDB's, PostgreSQL's and ClickHouse's forms
draw the same section, because every engine shares one UI. Read this page before you change what a
checkbox, a mode or a name in that section does.

The trap: the form never connects. It lists names from the cache, and it reaches the server only
while the connection is already open.

Two words this page uses:

- A **container** is a row whose children a rule covers: the connection for its databases, a database
  for its collections or schemas, a schema for its tables.
- The **mode** of a rule says what happens to a child that the rule does not name, such as a new one.
  In the mode `ignore` it shows ("New databases show"). In the mode `allow` it stays hidden ("New
  databases stay hidden").

## Where the code is

| File | What it holds |
|---|---|
| `treeFilter/treeFilter.rows.ts` | The rows as data: the checkbox, the hidden count, the mode, stale names, notes and pages. Pure. |
| `treeFilter/treeFilter.sources.ts` | Where the names come from: the catalog cache, and the server while the connection is open. |
| `treeFilter/treeFilter.editor.ts` | The editor: listings, open rows, pages, search, and the changes. Each form creates one. |
| `treeFilter/treeFilterSection.tsx` | The view, on the app's `Tree` component. |
| `connectionModal.everyDatabase.tsx` | MongoDB's every-database collection rule, under the tree. |

The paths are under `src/renderer/features/modals/system/connectionModal/`.

## The rules it keeps

- **A checkbox changes the rule of the row's container**, with `changeTreeVisibility`, as Hide and
  Show Again in the tree do. A database's checkbox leaves its children's rule as it is.
- **A mode change keeps the checked set** (`changeRuleMode`): the names are converted with the
  listed children. A name the server does not list is dropped, because no row shows it in either
  mode.
- **The form never connects.** `open` reads the cache; `list` reaches the server only while
  `connectionStatusesQuery` says the connection is online. A connection that opens while the form
  shows lists what it could not list before.
- **MongoDB's every-database rule** is the form's own field. A checkbox keeps it, and a row it
  hides is off with a link to its section. The section's summary, the link and the row menu's
  reason come from one function, `everyDatabaseWords(mode)` in `treeFilterRow.tsx`. So they name the
  same mode: "Collections hidden in every database" with "hidden in every database", or "Collections
  shown in every database" with "not shown in every database".
- **The section is a Disclosure inside a Disclosure.** The chevron's rotation reads its own
  `<details>` through a child selector, because `group-open:` matches the open outer section too
  (see the primitive's comment).
- **The SQL own database** is always checked and locked: the sidebar always shows it.
- **Save.** MongoDB's profile input carries `childFilters` (an empty list removes them), and the
  SQL form's `setProviderTree` carries them too. The form's value wins. A filter-only save keeps
  the revision: `filterConfig` is a view column, and the tree options are UI state.
- **Bounds.** A change over the shared bounds writes nothing and shows `limitError`.

## The keyboard

The section is the shared `Tree` with `checked` rows (`aria-checked`). Space reaches the tree's
`onDoubleClick` as a `keydown`, and the view toggles only then, so a mouse double click does not
toggle twice. The checkbox is the `Checkbox` primitive's `presentational` variant: the tree owns
the keys. Shift+F10 opens a row's menu. A container's menu has the mode, Show All, Hide All and Add
a Name. A row with no children has Hide or Show Again, and a stale name has Remove from the Filter.

## Entry points

`edit-connection` takes `section: 'filter'`, which opens the form with the section open and in
view. A tree's "N hidden" row has Edit Hidden Objects (`profile.editFilter`), and the Edit link
of a MongoDB list that the filter hides completely opens the form there.
