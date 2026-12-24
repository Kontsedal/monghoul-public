---
title: Modal forms: format labels, field lists and settings rows
type: guide
covers:
  - src/renderer/features/modals/dataTransfer/formatIcons.tsx @5d8bd3949399
  - src/renderer/features/modals/collection/createIndexModal/
  - src/renderer/features/modals/dataTransfer/generateDataModal/
  - src/shared/schemaCuration.ts @edbcc268d155
edges:
  - {type: part-of, target: modal-conventions.md}
  - {type: related, target: ../decisions/no-width-may-break-the-content.md}
last_verified: 2026-12-22
confidence: high
---

# Modal forms: format labels, field lists and settings rows

Use this page for the shapes that repeat in the data modals. They are the label of a file format, a
list whose rows a person adds and removes, a list whose rows open settings, and enum values. The map of the modal pages is [modal-conventions](modal-conventions.md).

## Format Label Conventions

Use the same label for a file format in every import and export modal, and give it its icon
through `SelectOption.icon` from `FORMAT_ICONS` (`features/modals/dataTransfer/formatIcons.tsx`). Never
put an emoji in the label string: `formatIcons.tsx`'s header says why.

| Format | Label | Icon |
|---|---|---|
| JSON from MongoDB | `JSON/EJSON (Array or NDJSON)` | `FORMAT_ICONS.json` |
| JSON from a SQL table | `JSON (Array or NDJSON)` | `FORMAT_ICONS.json` |
| CSV | `CSV/TSV Files` | `FORMAT_ICONS.csv` |
| Excel for a MongoDB collection | `Excel Files (.xlsx, .xls)` | `FORMAT_ICONS.excel` |
| Excel for a SQL table or database | `Excel Files (.xlsx)` | `FORMAT_ICONS.excel` |

Export Database of a SQL database writes `JSON (Array of Objects)`. Of a MongoDB database it uses the
MongoDB labels.

## Dynamic Field Lists

For modals that let users add and remove rows, such as index fields or filter conditions, follow
`CreateIndexModal` (`createIndexModal.view.tsx`):

- Each row is a flex container: move-up and move-down arrows, the field input, the row's own
  toggles, and a remove button. The arrows and the remove button show only with two rows or more.
- The remove button is `Button` with `variant="dangerGhost"`: an icon on
  `--color-foreground-tertiary` that turns `--color-error` on a 15% error wash under the pointer. It is quiet until the pointer is on it, because a row of red
  icons reads as a row of errors.
- A toggle such as ASC or DESC is the field's height, corner and edge token
  (`--color-border-control`), on `--color-background-tertiary` with `--color-foreground` text.
  Neither direction is a status, so neither gets a status colour such as info or warning.
- The Add button is a dashed `--color-border-control` box with `--color-foreground-tertiary` text,
  and it takes `--color-primary` only under the pointer. It is a control, so it takes the control
  edge, as the Schema view's Add value and the aggregation builder's dashed Add Stage do.

```tsx
{/* Add button pattern */}
<button
  type="button"
  onClick={ctrl.addField}
  className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors border border-dashed text-foreground-tertiary border-[var(--color-border-control)] hover:text-primary hover:border-primary hover:bg-[color-mix(in_srgb,var(--color-primary)_6%,transparent)]"
>
  <MdAdd size={14} />
  Add Field
</button>
```

## A settings tree: one column set for the row and what it opens

`Dynamic Field Lists` above covers a flat list of rows. This covers a list where each row opens
settings of its own, as in `GenerateDataModal`.

**The row and the well it opens are laid on one column template.** That is the whole rule. A well
on its own layout adds left edges that match none of the row's columns, so the pane teaches the eye
a table and breaks it when anything expands. In a narrow pane the well takes the whole row.

| Part | Rule |
|---|---|
| The row | a grid, not a flex row. One column per control, and exactly ONE column flexes |
| The well | a second grid on the same template, holding one item at the row's name column |
| Inside the well | `label \| controls`, every line, including the one that "obviously" needs no label |
| Order | what the value IS first, then its modifiers. The same order for every type |
| Grouping | ONE mark. A tint defines a region; an indent, a border and a coloured heading beside it are three more |

**Only one column may flex, and it should be the name.** With every column fixed, a row overflows
the moment the pane is narrower than their sum. `minmax(0,1fr)` on one column cannot overflow: it squeezes the control that can give way and
leaves the columns where they are. Wrapping saves the width by breaking the columns, which is the
thing the grid exists to hold.

**Wrap inside a cell, not across the row.** The value line holds a mode, a category and a method,
and anchoring the well to the name column makes that line shorter. `flex-wrap` on that cell
drops the method to a second line with its words intact. The row above it still cannot break.

**A row measures its own box, not the pane.** `@container` goes on each row's wrapper. A nested
child sits inside a well narrower than the pane, so a query against the pane would promise it room
its own parent does not have. Below the floor the type select takes a line under the name;
[no-width-may-break-the-content](../decisions/no-width-may-break-the-content.md) is the decision,
and the floor is derived from the fixed columns rather than picked.

**What a gate can and cannot see here.** `generateDataModal.view.client.test.tsx` checks that
the row and the well carry the same template and the same padding. It also checks that the well
groups with a tint and nothing else, and that the null rate reads last. happy-dom computes no layout, so none of that
proves the columns land on the same pixels. `bun run layout:check 'Modals/Generate Data Expanded'`
and a throwaway CDP probe over the story answer that.

## Schema Enum Values

When converting `SchemaField[]` to `FieldNode[]` for data generation, check for `enumValues` on each field. It is the projection the schema store writes: the observed values the collection's rules keep, plus the user's value edits (`src/shared/schemaCuration.ts`). When a field has some, auto-set the field's value config to `list` mode:

```tsx
if (field.enumValues && field.enumValues.length > 0 && PRIMITIVE_TYPES.includes(type)) {
  node.valueConfig = {
    mode: 'list',
    valueList: field.enumValues
  };
}
```

This gives users pre-populated enum values that they can edit or switch to a different generation mode. By default a field gets values when it has at most 20 distinct values, each seen 5 times or more on average, nulls not counted (`DEFAULT_SCHEMA_RULES` in `src/shared/schemaCuration.ts`). Each collection can change the rules on the Schema modal's Detection rules tab. Read `enumValues`, never `values`: `values` holds every tracked value with its count, including the ones the rules or the user left out.
