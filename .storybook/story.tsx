/**
 * `scene({...})` — one story, in four lines.
 *
 * Every story in the catalog is the same three decisions: which workspace is open, what the rest
 * of the sidecar says, and what to do once it has rendered. This turns those into a literal so a
 * story file reads as a list of states rather than a list of Storybook boilerplate, and so the
 * wiring (a `world()` that answers every read, a `Scene` that owns readiness) cannot be got wrong
 * one story at a time.
 */

import type { StoryObj } from '@storybook/react';
import { world } from './fixtures';
import type { HealthFixture } from './fixtures/health';
import type { WorkspaceFixture } from './fixtures/workspace';
import { DEFAULT_WORKSPACE } from './fixtures/workspaces';
import type { MockWorld } from './mocks/trpc';
import { Scene, type SceneStep } from './scene';

export type SceneOptions = {
  /** What is open. Defaults to `DEFAULT_WORKSPACE`. */
  workspace?: WorkspaceFixture;
  /** Per-story answers, layered over the base world. */
  world?: MockWorld;
  /**
   * What the sidecar's health probe answers, and how soon the loop probes (`fixtures/health.ts`).
   * Defaults to a healthy sidecar, so the banner stays hidden.
   */
  health?: HealthFixture;
  /** What to do once the app has rendered — open a modal, run a command, click something. */
  steps?: SceneStep[];
  /**
   * Which built-in theme the app is on. Almost never set — `Themes/*` is the file for that — but
   * it travels as a parameter rather than a Storybook global, because the toolbar picker has to be
   * able to override it. See `theme-toolbar.tsx`.
   */
  themeId?: string;
  /**
   * Render a detached window of this tab instead of the main window:
   * its own root (`createDetachedRoot`) and its own view, as `main.tsx` mounts it for
   * `#/detached/{tabId}`. The workspace needs the tab's window row (`detachedWorkspace`).
   */
  detachedTabId?: string;
  /**
   * The console errors the scene makes on purpose, by a text each holds, such as the log line of a
   * call the world fails with `mockError`. Any other console error still fails `bun run shot`.
   */
  expectedErrors?: readonly string[];
};

export function scene(options: SceneOptions = {}): StoryObj {
  const fixture = options.workspace ?? DEFAULT_WORKSPACE;
  const themeId = options.themeId ?? 'monghoul-dark';
  const detachedTabId = options.detachedTabId;
  const expectEditor = detachedTabId
    ? fixture.byId[detachedTabId]?.type === 'query'
    : hasVisibleQueryTab(fixture);
  return {
    parameters: {
      world: world(fixture, options.world, { themeId }),
      themeId,
      ...(options.health ? { health: options.health } : {}),
      ...(detachedTabId ? { detachedTabId } : {})
    },
    render: () => (
      <Scene
        steps={options.steps ?? []}
        expectEditor={expectEditor}
        {...(detachedTabId ? { detachedTabId } : {})}
        {...(options.expectedErrors ? { expectedErrors: options.expectedErrors } : {})}
      />
    )
  };
}

/**
 * Will this workspace put a Monaco editor on screen?
 *
 * Only the ACTIVE tab of each panel is mounted, so a workspace with nine query tabs behind a
 * cluster monitor shows no editor at all. Answering that here — where the fixture is — is what
 * lets the scene wait for the editor deterministically instead of guessing from the DOM.
 */
function hasVisibleQueryTab(fixture: WorkspaceFixture): boolean {
  // A PostgreSQL draft shows a Monaco editor too.
  return fixture.tabs.some(
    (tab) => tab.active && (tab.type === 'query' || tab.type === 'provider-query')
  );
}

/** Shared `meta` for a full-app story file — every scene is the whole window. */
export const fullscreen = {
  parameters: { layout: 'fullscreen' as const }
};
