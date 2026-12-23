---
title: A dependency verdict from the middle of an upgrade sweep is not a verdict
type: pitfall
covers:
  - package.json @6f46cb897c4e
  - scripts/storybook/storybook-shot.ts @ea100613541f
edges:
  - {type: related, target: ../guides/testing.md}
  - {type: related, target: flaky-not-broken.md}
last_verified: 2026-12-23
confidence: high
---

# A dependency verdict from the middle of an upgrade sweep is not a verdict

A measurement that blames a package while many packages move at once proves nothing, even when it
is careful and reproducible on that tree. Read this page before you pin a package back because of a
failure. A Storybook release can look like it hangs the Vite
dependency optimizer on such a tree and run cleanly on a clean one.

Two mechanisms follow, and either one is enough:

- `bun install` does not prune. Bump a package and its old dependency tree can stay under
  `node_modules` beside the new one, although the lockfile dropped it. So "reverting only this
  package fixes it" describes a state you cannot reach: neither direction returns a clean tree.
- With several packages moving, the failure has several candidate causes.

## The rule

To say a package broke something, retest that package alone, on a clean tree:

```sh
rm -rf node_modules && bun install     # not `bun install` on top of the old tree
rm -rf node_modules/.vite node_modules/.cache/storybook
```

Deleting `node_modules/.vite` alone is not enough. It clears Vite's prebundle, not the dependency
tree the prebundle is computed from.

Also rule out a loaded machine before you name a cause: see [flaky-not-broken](flaky-not-broken.md).

## Why a dev-tool pin costs more than usual here

Storybook swaps the sidecar transport for a mock with a Vite plugin in `.storybook/main.ts`. A
break in that swap shows only when a cold Storybook renders app-level stories, for example with
`bun run shot`. While Storybook is pinned back on a wrong verdict, nothing tests the swap against
the newer version.
