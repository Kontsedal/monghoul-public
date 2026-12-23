---
title: Drizzle omits an `undefined` value from `.set()`, so a clear that passes `undefined` writes nothing
type: pitfall
covers:
  - src/sidecar/connections/connectionsRepository.ts @dbeb829175e9
edges:
  - {type: related, target: ../guides/db-tab-fields.md}
  - {type: documented-in, target: ../guides/db-guide.md}
  - {type: tested-by, target: ../../tests/clientIntegration/connectionModal.client.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# Drizzle omits an `undefined` value from `.set()`, so a clear that passes `undefined` writes nothing

Read this page before you write a repository `update`, or a form field that the user can clear.
Drizzle is the library that writes the app's own SQLite store. 
`db.update(table).set({ col: undefined })` does not write `NULL`. It leaves `col` out of the `UPDATE` statement, so the
column keeps whatever it had. That is the right default, because it is what makes a partial update partial.
And it is a trap wherever the renderer's word for "no value" is `undefined` rather than `null`.

## Where it bites

The connection modal has per-connection overrides that the user can also unset: schema analysis,
which is `on`, `off` or no override. The other is its sample size (`50`, `100`, `500` or no override). The form's
word for "no override" is `'default'`, and the modal sends it as `null`. The sidecar drops each
`null` when it turns the input into a `ConnectionData` (`mongoProfileInput.ts`), so the repository
gets an absent field.

A repository that tests only for the form's word is wrong:

```ts
autoSchemaAnalysis: data.autoSchemaAnalysis !== 'default' ? data.autoSchemaAnalysis : null,
```

`undefined !== 'default'` is true, so `undefined` goes to Drizzle and the column is omitted. No
save can then clear an override: set "Schema analysis: Off", set it back to "Default", save, and
it is still Off. The twin is `String(undefined)`, which writes the text `'undefined'` into the
column.

`connectionsRepository.ts` uses one helper for both the insert and the update:

```ts
function overrideOrNull(value: string | number | undefined): string | null {
  if (value === undefined || value === 'default') return null;
  return String(value);
}
```

## Why it is silent

- Nothing fails. The save resolves and the toast says "updated successfully". Only a second open
  shows the stale value.
- A fresh-state test cannot see it. The bug needs a column that already holds something, so the
  test needs two saves. The regression test is "turning every switch back off returns the row to
  its defaults" in `tests/clientIntegration/connectionModal.client.integration.test.ts`.

## How to apply

- In a repository `update`, **every** column whose value can be `undefined` needs an explicit
  `?? null` (or a helper like the one above). A bare `data.field` is only safe when the caller is
  guaranteed to send it.
- Decide which side owns the clear and say so at the boundary: either the payload sends `null`,
  or the repository maps `undefined` → `null`. A decision split across the two produces this bug.
- `connectionsRepository.update` passes `timeout`, `connectionMode` and `connectionType` on as they
  come. The modal always sends all three. A new caller that leaves one out keeps the stored value.
- The same lesson in a different mechanism, a JSON `data` column merged field by field, is
  [db-tab-fields](../guides/db-tab-fields.md), where `null` is likewise
  the clear and `undefined` means "not mentioned".
