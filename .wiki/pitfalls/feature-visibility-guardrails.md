---
title: Rules for a feature the user can hide
type: pitfall
covers:
  - src/renderer/featureVisibility/featureRegistry.ts @f2718835797c
  - src/renderer/features/appMenuDrawer/appMenuDrawer.controller.ts @8b0ab646b99e
  - src/renderer/results/resultViewer.viewSelection.ts @8d0df464d446
last_verified: 2026-12-23
confidence: high
edges:
  - {type: related, target: ../decisions/ui-feature-visibility-debloater.md}
---

# Rules for a feature the user can hide

A user can switch off parts of the interface in the settings, which the code calls feature
visibility or the debloater. `FEATURE_REGISTRY` lists the features that have a switch. Read this
page before you add one. The trap: a wrong entry lets a user hide something with no way to bring it
back.

- **`featureId` ≠ menu-local `id`.** `MenuItem.id` is only unique within a menu (`delete`, `copy-value` recur). Registry feature ids are global and namespaced (`ctx.sidebar.import`, `result.view.tree`). One feature id can map to several menu items (e.g. `import-database` + `import-collection` → `ctx.sidebar.import`).
- **Never register the settings entry.** The footer "Monghoul vX" app-menu trigger is deliberately absent from `FEATURE_REGISTRY` so users always have a way back into settings to un-hide things.
- **Never register an undo.** The tree's Hide carries `ctx.sidebar.hide`, and its Show Again carries no feature id: a hidden Show Again would leave a hidden row with no way back from its menu.
- **Never register the Connections tree** (`sidebar.connections`) because it is the core navigation.
  Favorites, Pinned and "New folder" may have a switch.
- **≥1 non-chart result view stays enabled, over every engine.** `canHideFeature()` in
  `appMenuDrawer.controller.ts` locks the toggle of the last visible non-chart view. A lock for each
  engine was rejected because it locks Table or Raw for a MongoDB user who keeps only Tree. A SQL or
  Redis result needs no lock, because at run time `visibleResultViews` filters a result's views; if
  filtering would empty them or leave chart-only, it force-includes the fallback. The fallback is
  `getDefaultView(resultType)` on MongoDB, Table on a SQL read and Explain on a plan. On Redis it is
  Table or the result's first view. A hidden *active* view falls back to a visible one. On MongoDB
  an effect in `resultViewer.viewSelection.ts` does it. A SQL read shows the first view left
  (`shownViewOf` in `providerQuery.resultViews.ts`). A plan does the same in
  `providerQuery.plan.ts`, so its Explain member follows the view shown. The Redis console does it
  in its `view`. A locked switch keeps keyboard focus (`focusableWhenDisabled`) and names its reason
  (`describedBy`).
- **An engine tag is a claim.** `engines` on a registry entry says where the toggle hides something. A new SQL or Redis row with a `featureId` changes that set, and `engineCoverage.client.test.ts` fails until the entry says so.
- **Default visible, store only hides.** `useFeatureVisibility().isVisible` returns `true` for
  unknown/absent ids and while the query loads. So a new feature is on, and nothing disappears for a
  moment at the first launch.
- **Hiding is non-destructive.** Guards wrap visual triggers only, never the `useCommand` registration or command dispatcher. So keyboard shortcuts or command-palette entries keep working for hidden features.
