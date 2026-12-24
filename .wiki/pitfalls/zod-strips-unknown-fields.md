---
title: Zod silently strips unknown fields
type: pitfall
covers:
  - src/sidecar/schema/schemas.ts @9ccf8327ab0c
  - src/sidecar/providers/profile/profileInputSchema.ts @f46689f25a8e
  - src/sidecar/databaseMap/databaseMapRouter.ts @93e2f82a1e8c
edges:
  - {type: documented-in, target: ../guides/db-guide.md}
last_verified: 2026-12-22
confidence: high
---

# Zod silently strips unknown fields

Zod checks the inputs of every tRPC route. A field that the route's schema does not name is lost
with no error, so add a new field to the schema first. The default Zod object parser removes unknown
keys from the output. It gives no error and no warning. The repo uses Zod 4.6.7, and a check with
`z.object({a: z.string()}).parse({a: 'x', b: 1})` returns `{a: 'x'}`. This applies to every plain
`z.object(...)` in the sidecar.

## Where the schemas live

- Many tRPC inputs are plain `z.object(...)` calls written inline in the router file. One example is `src/sidecar/databaseMap/databaseMapRouter.ts`.
- `src/sidecar/schema/schemas.ts` holds only the shared schemas. These are the layout, the window bounds, the read preference, the collapsed sections, and the chart, tree, preview drawer, table and document configs. It does not hold every tRPC input.
- Other routes use `z.strictObject`, such as the profile inputs in `src/sidecar/providers/profile/profileInputSchema.ts` and the catalog routes. A strict object refuses an unknown key with an error, so it does not strip.

## What this looks like in practice

You add a new column or field. The tRPC mutation accepts it on the wire. The logs show the request with the field. When the router body reads `input`, the field is gone. The router writes the row without it.

If you forget to add the field to the Zod schema:

- The DB has the column.
- The renderer sends the field.
- The network tab shows the field.
- `input.myField` in the router is `undefined`.
- The row is inserted with the column missing or with the default.

Zod does not throw and nothing is logged. The field is lost between the wire and the handler.

For example, `chartConfigSchema` in `src/sidecar/schema/schemas.ts`, and the `chart_set` and
`favorite_save` schemas, must each name every chart setting. A schema without `showTrendLine` drops
the trend line of a saved scatter chart.
`src/shared/chart/__tests__/chartConfigSchema.unit.test.ts` parses a scatter config through each.

## Why it is hard to see

- The failure happens at run time. TypeScript types `input` from the Zod schema. When you forget the field, TypeScript also stops seeing it, so the types agree with the loss.
- A test that checks only the response path misses it. The request and the response both come from the parsed schema, so both agree.

## How to apply

- Update the Zod schema of the route first when you add a field that a tRPC route accepts.
- If a field works in the renderer mock but disappears on the real server, check the Zod schema before anything else.
- To keep unknown keys, use `z.looseObject({...})`. The `.passthrough()` method also works in Zod 4. Avoid both by default, because the strip default protects the handler from keys it did not expect.
- To refuse unknown keys, use `z.strictObject({...})`.

## Related

- [how-to-sidecar](../guides/how-to-sidecar.md#a-store-column): the last step of a new column is the input schema.
