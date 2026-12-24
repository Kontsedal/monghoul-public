# Map: storage and migrations

The local SQLite store: its schema, the migration stages, what the workspace keeps, and the secrets
at rest. To add a column or a table, follow the steps in [how-to-sidecar](../guides/how-to-sidecar.md#a-store-column). Each line is one page and the question it answers. Back to [the router](../index.md).

## The store and its schema

- [storage](../modules/storage.md): which tables and JSON columns are in the store, and how does it open?
- [db-guide](../guides/db-guide.md): which rules and traps does a schema change have, and where is each part?
- [db-stage-writing](../guides/db-stage-writing.md): how do I write a migration stage, or rebuild a table?
- [store-stages](../modules/store-stages.md): which stages exist, what did each do, and what if one fails?
- [AppDatabase](../entities/AppDatabase.md): how does the store open: the PRAGMAs, the v1 upgrade, the default workspace?
- [sqlite-no-migration-framework](../decisions/sqlite-no-migration-framework.md): why our own stage list and no migration framework?
- [tab-check-constraint-rebuild](../pitfalls/tab-check-constraint-rebuild.md): why does a new tab type need a rebuild of the `tabs` table?
- [zod-strips-unknown-fields](../pitfalls/zod-strips-unknown-fields.md): why does a new field vanish between the wire and the handler?
- [drizzle-set-omits-undefined](../pitfalls/drizzle-set-omits-undefined.md): why does a clear that passes `undefined` write nothing?
- [bun-sqlite-prepare-keeps-the-store-open](../pitfalls/bun-sqlite-prepare-keeps-the-store-open.md): why does a rename of the store fail with EBUSY?
- [sqlite-vacuum-into-refuses-an-empty-target](../pitfalls/sqlite-vacuum-into-refuses-an-empty-target.md): why does `VACUUM INTO` fail on macOS 27?

## The workspace: windows, panels and tabs

- [workspace](../modules/workspace.md): where are windows, panels, tabs and every preference that is not a connection?
- [WorkspaceRepository](../entities/WorkspaceRepository.md): how is a tab row saved, updated and loaded?
- [db-tab-fields](../guides/db-tab-fields.md): which files does a new per-tab field touch?
- [two-workspace-writers-interleave-at-an-await](../pitfalls/two-workspace-writers-interleave-at-an-await.md): why must a workspace write take the lock?
- [tab-save-lanes](../flows/tab-save-lanes.md): how does a tab's text reach the store in order, and what happens on a conflict?
- [sidebar-tree-store](../modules/sidebar-tree-store.md): what does the store keep of the sidebar: sections, folders, moves, row IDs?

## Secrets at rest

- [password-storage](../modules/password-storage.md): where is a saved password, and what if there is no keyring?
- [secrets-key-in-os-keychain](../decisions/secrets-key-in-os-keychain.md): why the OS keychain, and why does a stored URI hold no password?
