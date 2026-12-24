---
title: A user can hide parts of the interface, and one registry drives every switch
type: decision
covers:
  - src/renderer/featureVisibility/featureRegistry.ts @f2718835797c
  - src/renderer/featureVisibility/featureVisibilityContext.tsx @f68e2f41aa45
  - src/renderer/featureVisibility/featureVisible.tsx @08c925a72c3b
  - src/renderer/components/menu/index.tsx @733a453bf0ba
  - src/renderer/components/menu/menuSubmenu.tsx @360bb1ee72fe
  - src/renderer/features/sqlQuery/resultArea/providerQuery.resultViews.ts @a618503a9835
  - src/sidecar/workspace/uiState/uiStateRepository.ts @92be5388dc88
  - src/renderer/workspace/providers/actionMenu.ts @76179c31f4e6
last_verified: 2026-12-23
confidence: high
edges:
  - {type: uses, target: ../modules/storage.md}
  - {type: documented-in, target: ../../FEATURES.md}
---

# A user can hide parts of the interface, and one registry drives every switch

The settings have an Interface page where a user hides buttons, menu rows and views they do not use.
The code calls this feature visibility, or the "debloater". One registry drives both the switches
and every place that hides something. Read this page before you add a part that a user can hide.

## Storage — one JSON map, not many columns

`ui_state.featureVisibility` is a single `text('feature_visibility', { mode: 'json' })` column holding `Record<featureId, boolean>` (`ui_state` in `src/sidecar/platform/storage/appStateTables.ts`). It mirrors `keybindingOverrides` end-to-end: repository get/set (`src/sidecar/workspace/uiState/uiStateRepository.ts`), model passthroughs (`src/sidecar/workspace/uiState/uiStateModel.ts`), and `uiState.getFeatureVisibility` / `setFeatureVisibility` tRPC procedures (`src/sidecar/workspace/workspace.ts`). **Default is visible**. Only explicit `false` overrides are stored, so new features light up automatically and there is no flash-hide while loading.

The column is in the head schema (`schemaSql.ts`), which a fresh install creates. The `v1-baseline` stage adds it to an older store. Test databases run the head schema, so they have the column with no extra edit. See [sqlite-no-migration-framework](sqlite-no-migration-framework.md).

## Registry + access

- `src/renderer/featureVisibility/featureRegistry.ts` — typed `FeatureDef[]` (id, label, group, optional subgroup). Single source of truth. IDs are namespaced and are **not** the menu-local `MenuItem.id`.
- `FeatureVisibilityProvider` / `useFeatureVisibility()` → `isVisible(id)` (`src/renderer/featureVisibility/featureVisibilityContext.tsx`): one load-once query + a single memoized value. `deps.features` (`FeatureVisibilityService`) mirrors the effective map into olas, so a controller calls `ctx.deps.features.isVisible(id)`. Views use the `<FeatureVisible id>` gate primitive (`src/renderer/featureVisibility/featureVisible.tsx`), which reads the context directly. That is a sanctioned shared-component context read, so a view needs no controller hop.

## Engines

One feature id hides its part on every engine that has it. For example, hiding `ctx.sidebar.export`
hides Export on MongoDB, the SQL engines and Redis. `FeatureDef.engines` names those engines. An absent list means every
engine. The Interface page names them in a muted line under a row's label, with one "SQL" for all the SQL
engines (`engineTags`). Its Show list keeps one engine's rows and the rows of every engine
(`featureShownFor`). The filter is a controller signal, `interfaceEngine`, and is not stored.

The engines are a claim, so a test holds them: `src/renderer/featureVisibility/__tests__/engineCoverage.client.test.ts`
derives each `ctx.sidebar.*` id's engines from the sidebar actions that carry it. It uses the target
kinds' prefixes (`postgresqlObject`, `redisDatabase`; a bare kind such as `database` is MongoDB).
The same file checks every registry id is used in the renderer.

SQL and Redis sidebar rows reach a toggle only through their action descriptor's `featureId`. The SQL
table rows carry `ctx.sidebar.createTable`, `copyDdl`, `copyAs`, `maintenance` and
`createIndex`; Redis Import Keys carries `ctx.sidebar.import`. The Redis key list builds plain menu
items, which carry `ctx.redis.copyBase64` and `ctx.redis.deleteMatching` directly.

Result views use one helper on every engine, `visibleResultViews`: MongoDB's `supportedViews`,
the SQL draft's `readViews` and `planViews` (`providerQuery.resultViews.ts`) and the Redis
console's `views`. The whole result header (`resultHeader`) stays MongoDB-only, because a SQL
result's paging is in its header; its parts carry their ids on every engine.

## Render-site guards

- **Single elements** (footer items, sidebar sections, editor toolbar, result-header parts) → wrapped in `<FeatureVisible>`.
- **List cases** → filtered in the controller: result view modes in `resultViewer.viewSelection.ts`
  (`supportedViews`), and every context menu through the `featureId` of its row. A row from
  `createActionMenu` takes it from its action descriptor; a plain menu item sets it itself. No
  helper stamps ids by item id. The shared `Menu` then filters hidden items once, for the drawing and
  the keyboard alike. It drops emptied sections and filters the rows of every submenu the same way. A submenu with no row left is hidden. The code is in `src/renderer/components/menu/index.tsx`
  and `menuSubmenu.tsx`. `createActionMenu` (`workspace/providers/actionMenu.ts`) gives each row its
  `actionId` from the action descriptor. See
  [renderer-shared-components](../modules/renderer-shared-components.md). So a place that renders a
  `Menu` needs no guard of its own.

See [feature-visibility-guardrails](../pitfalls/feature-visibility-guardrails.md) for the invariants (never hide the settings entry, the Connections tree, or the last non-chart result view).
