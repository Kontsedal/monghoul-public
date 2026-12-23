---
title: Adding a field to a tab
type: guide
covers:
  - src/sidecar/workspace/workspaceRepository.ts @73aace176f90
  - src/sidecar/workspace/tabs/tabRowDecoder.ts @b085269af036
  - src/sidecar/workspace/workspaceModel.ts @b1019e7a9ea0
  - src/sidecar/query/mongodbTabs.ts @0a839453a49c
  - src/shared/types.ts @4a404e55f71b
  - src/sidecar/workspace/tabs/redisTabWrites.ts @423e7a8d256a
  - src/sidecar/workspace/tabs/tabRowEncoder.ts @0aa6e6e47291
  - src/shared/providers/mongodb/mongoTabPayload.ts @ccf2ffbdfb65
  - src/sidecar/workspace/tabs/providerTabData.ts @274529361dee
  - src/sidecar/workspace/tabs/redisTabData.ts @8e27c798e663
  - src/shared/tabTypes.ts @35526dfe2245
edges:
  - {type: related, target: db-guide.md}
  - {type: related, target: ../pitfalls/zod-strips-unknown-fields.md}
  - {type: related, target: ../modules/workspace.md}
last_verified: 2026-12-22
confidence: high
---
# Adding a field to a tab

Use this page to add a stored field to a tab, or to find why a tab setting is lost after a restart.
The `tabs` table keeps the fields of each kind in a `data` JSON column, so a new field needs no
migration stage. A MongoDB query tab's field passes three mapping points, and then the files under
"Other files". A SQL tab and a Redis tab have their own mapping, below.

The trap: a field that misses a mapping point works until the app restarts. The tab in memory still has
it, so a test inside one session passes. Test a write, a restart of the sidecar and a read.

## The mapping points

The save mapping and the update list live in `tabRowEncoder.ts`. `workspaceRepository.ts` calls them.

1. **Save mapping** — `encodeTabData()` in `tabRowEncoder.ts` turns a new tab into its `data` JSON, and `createTab()` calls it. Add the field to the data object:
   ```typescript
   data = { ..., myField: queryTab.myField };
   ```

2. **Update fields list** — `updateTab()` writes only the fields listed in `TAB_DATA_FIELDS` (`tabRowEncoder.ts`). Leave a write-once field out of the list, as `origin` and `mcpResultLimit` are. Add the field name:
   ```typescript
   export const TAB_DATA_FIELDS = [ ..., 'myField' ];
   ```

3. **Load decoding** — `tabRowDecoder.ts` turns the `data` JSON back into the tab's shape. Add
   the field to the schema for its tab type:
   ```typescript
   myField: myFieldSchema.optional().catch(undefined),
   ```
   `.catch()` rather than a bare optional, because the rule on the read side is **degrade the
   field, never the tab**. A stored value that no longer validates opens at its default instead of
   failing the whole workspace. Reuse the schema `src/sidecar/schema/schemas.ts` validates the
   tRPC input with, rather than restating the shape. A second copy drifts, and the drift strips a
   persisted setting silently.

## The payload version

A query tab's `data` also carries a top-level `version` (`MONGO_TAB_VERSION` in
`src/shared/providers/mongodb/mongoTabPayload.ts`). `encodeTabData` writes it, and every data write
to a query row adds it. A row with no `version` is the 1.x form and reads as version 1.

A row with any other value (`null` and `"1"` too) is a payload from a newer app. `rowToTab` reads it
as an unavailable query tab (`unavailableQueryData`): the stored code if it is a string, otherwise the
stored payload as JSON, with no connection and `payloadUnavailable: true`. `TabPayloadUnavailableError`
refuses every data and result write to it. Its title, panel and order still change.

A new field needs no version change while an older build can read the row without it. Change
`MONGO_TAB_VERSION` only for a shape an older build cannot read. A SQL tab and a Redis tab carry a
version of their own. The other kinds have none. A row of an unknown kind reads as a JSON viewer of
its payload (`unknownKindData`).

## What a missing point does

- **No save mapping:** a tab created with the field loses it, and keeps it only from the next update.
- **No entry in the update list:** no update is ever written, and nothing reports it.
- **No load decoding:** `bun run typecheck` fails and names the field. `TabDataParity` at the bottom of
  `tabRowDecoder.ts` checks that every `Tab` field that lives in the `data` column is declared there.

`TabDataParity` covers top-level fields only. Nothing reports a missing member of a nested config
object, such as `TreeConfig`. That is the other reason to share one schema with the write side.

## Other files

1. `src/shared/types.ts` — add the field to the `QueryTab` type
2. `src/sidecar/workspace/workspaceModel.ts` — add an `updateTabMyField()` method
3. `src/sidecar/query/mongodbTabs.ts` — add the tRPC mutation
4. The renderer controller that owns the setting: call the mutation through `createMutation`. A write that more than one feature makes goes in `src/renderer/data/writes/tabs.ts`

Add a column of its own in `schema.ts` only when SQL must filter or index the field. That needs a migration stage: see [db-stage-writing](db-stage-writing.md).

## A provider tab and a Redis tab have their own mapping

A `provider-query` tab, which is a SQL tab, does not use the three points above. `providerTabData.ts` holds its decoder, `decodeProviderTabData`, which `rowToTab`
calls. It holds its encoder, `encodeProviderTabData`, which `encodeTabData` calls. It also holds
its request and view writes. A write goes through
`WorkspaceRepository.updateProviderTabData`, a link of the tab's chain that changes only its own
keys. A run's mark and result go through `updateProviderTabRun`. The mark is the
`execution` key, which the decoder reads and the encoder leaves out, so a clone has none. `assertPayloadWritable` refuses a MongoDB merge on such a row. `TAB_DATA_FIELDS` does not
write it. A new field on `ProviderQueryTab` (`src/shared/providers/providerTab.ts`) goes in
`providerTabData.ts`, and the `TabDataParity` row in `tabRowDecoder.ts` fails to compile if it is
missing.

A field the store does not hold goes in `RowLevelKeys` instead. `ClusterMonitorTab.providerId` is
one: `tab.get` and `tab.addClusterMonitor` add it from the profile, and
`encodeTabData` never writes it.

A `redis` tab has its own decoder in `src/sidecar/workspace/tabs/redisTabData.ts` and its own writes
in `src/sidecar/workspace/tabs/redisTabWrites.ts`.

## Clear a field with `null`, not `undefined`

`updateTab` in `workspaceRepository.ts` merges only fields that are `!== undefined` (`hasDataUpdates`). It
has to, because `undefined` is what "this one-field setter did not mention the other
fields" looks like. So a setter that clears by passing `undefined` writes **nothing at all**.
`hasDataUpdates` is false and the row keeps its old value, while the client's own optimistic patch
shows the field cleared. For the toolbar's read preference, that would keep routing every execution
to the node the user has deselected.

**`null` is the clear**: `updateTab` deletes the key from the merged JSON, and `rowToTab` then
reads it as `undefined`, which is what `QueryTab` says. Pass `myField ?? null` from the model's
setter (`workspaceModel.ts` `updateTabReadPreference`, which passes `readPreference ?? null`, is the worked example) and cast, since `Partial<Tab>` does not
admit `null`. Pinned by `src/sidecar/workspace/__tests__/workspaceTabFieldClearing.unit.test.ts`, which also pins the
other half: an unmentioned field survives a neighbouring write.

## A field with a rule on write: `codeRevision`

`codeRevision` is a query tab field that a plain setter does not write. `tab.setCode` goes through
`WorkspaceRepository.updateTabCode`, which compares the stored revision with the `expectedRevision`
the window sends, and raises it by one on each write. The field has the same mapping points as any
other: the `data` payload, the `TAB_DATA_FIELDS` list, `queryDataSchema` in `tabRowDecoder.ts` and the
`QueryTab` type. The decoder reads a row with no revision as 0 (`.catch(0)`), so the field needs no
migration stage. `tab.setCode` still broadcasts nothing, so the window learns the new revision from
the answer. See [flows/tab-save-lanes](../flows/tab-save-lanes.md).
