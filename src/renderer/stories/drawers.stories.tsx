/** The three docked drawers: they push the layout, and opening one closes another. */

import type { Meta, StoryObj } from '@storybook/react';
import {
  MCP_ACTIVITY,
  MCP_SETTINGS_ON,
  mockError,
  NO_APPROVALS,
  PENDING_APPROVALS
} from '../../../.storybook/fixtures';
import {
  click,
  command,
  drawer,
  fill,
  focus,
  scrollTo,
  wait,
  waitFor
} from '../../../.storybook/scene';
import { fullscreen, scene } from '../../../.storybook/story';

const meta: Meta = { title: 'Drawers', ...fullscreen };
export default meta;

/** The app menu — settings, appearance, diagnostics. */
export const AppMenu: StoryObj = scene({ steps: [drawer('app-menu')] });

/** The app menu's Interface tab of feature toggles. */
export const AppMenuInterface: StoryObj = scene({
  steps: [drawer('app-menu'), click('[data-testid="settings-tab-interface"]'), wait(200)]
});

/** The Interface page filtered to Redis. */
export const AppMenuInterfaceRedis: StoryObj = scene({
  steps: [
    drawer('app-menu'),
    click('[data-testid="settings-tab-interface"]'),
    click('[data-testid="interface-engine-filter"] [role="combobox"]'),
    // All engines, MongoDB, PostgreSQL, ClickHouse, SQLite, Redis.
    click('[role="option"]:nth-child(6)'),
    wait(200)
  ]
});

/** The General tab's MongoDB settings: the three that only MongoDB reads, under a heading. */
export const AppMenuMongodbSettings: StoryObj = scene({
  steps: [drawer('app-menu'), scrollTo('[data-testid="settings-mongodb"]'), wait(200)]
});

/** The Security line in each of the keychain's three failure states. */
export const AppMenuNoKeychain: StoryObj = scene({
  // `degraded`: rows were written under a root key this launch has not got. Read-only for
  // secrets — this is the one state that cannot save a new credential either.
  world: {
    'system.getSecretsStatus': {
      state: 'degraded',
      source: 'none',
      // Everything is unreadable in this state; the state itself is what the line reads.
      unreadableSecrets: 4,
      pendingSecrets: 0,
      migratedAt: '2026-09-08T00:00:00.000Z'
    }
  },
  steps: [drawer('app-menu')]
});

export const AppMenuForeignKey: StoryObj = scene({
  // `mismatch`: a working keychain key arrived and it is not the one the rows were written under.
  // The profile was copied to another machine. New credentials save normally here.
  world: {
    'system.getSecretsStatus': {
      state: 'mismatch',
      source: 'keychain',
      unreadableSecrets: 4,
      pendingSecrets: 0,
      migratedAt: '2026-09-08T00:00:00.000Z'
    }
  },
  steps: [drawer('app-menu')]
});

export const AppMenuWeakKey: StoryObj = scene({
  // `legacy`: no credential store on this machine at all, so the key is derived from the app's own
  // data. A Linux box with no Secret Service. Everything still works; the protection is weaker.
  world: {
    'system.getSecretsStatus': {
      state: 'legacy',
      source: 'none',
      unreadableSecrets: 0,
      pendingSecrets: 0,
      migratedAt: null
    }
  },
  steps: [drawer('app-menu')]
});

export const AppMenuUnswept: StoryObj = scene({
  // A keychain key is here, but the start-up sweep did not finish: 3 values still sit under the
  // older key. The row says so and asks for a restart.
  world: {
    'system.getSecretsStatus': {
      state: 'keychain',
      source: 'keychain',
      unreadableSecrets: 0,
      pendingSecrets: 3,
      migratedAt: '2026-09-08T00:00:00.000Z'
    }
  },
  steps: [drawer('app-menu')]
});

/** The theme editor, live-previewing the active theme against the app behind it. */
export const ThemeEditor: StoryObj = scene({ steps: [drawer('theme-editor')] });

/** Applying a library theme toasts with Undo, the app's one toast with an action. */
export const ThemeEditorAppliedUndo: StoryObj = scene({
  steps: [drawer('theme-editor'), click('[data-testid="theme-card-midnight-ocean"]'), wait(400)]
});

/** The Type Colors section, each row naming the types it paints. */
export const ThemeEditorTypeColors: StoryObj = scene({
  steps: [
    drawer('theme-editor'),
    click('[data-testid="theme-new"]'),
    click('[data-testid="theme-generate"]'),
    wait(300),
    click('[data-testid="theme-section-type-colors"]'),
    scrollTo('[data-testid="theme-color-swatch-other"]'),
    wait(200)
  ]
});

/** The colour filter with a search typed. */
export const ThemeEditorColorFilter: StoryObj = scene({
  steps: [
    drawer('theme-editor'),
    click('[data-testid="theme-new"]'),
    click('[data-testid="theme-generate"]'),
    wait(300),
    fill('[data-testid="theme-color-search"]', 'border'),
    wait(200)
  ]
});

/** The colour filter with nothing to show: the line that says so. */
export const ThemeEditorColorFilterEmpty: StoryObj = scene({
  steps: [
    drawer('theme-editor'),
    click('[data-testid="theme-new"]'),
    click('[data-testid="theme-generate"]'),
    wait(300),
    fill('[data-testid="theme-color-search"]', 'zzz'),
    wait(200)
  ]
});

/** Shoot at `--width 800`: "Modified only" wraps under the search. */
export const ThemeEditorColorFilterNarrow: StoryObj = scene({
  steps: [
    drawer('theme-editor'),
    click('[data-testid="theme-new"]'),
    click('[data-testid="theme-generate"]'),
    wait(300),
    fill('[data-testid="theme-color-search"]', 'border'),
    wait(200)
  ]
});

/** The colour picker with a full recent-colours row. */
export const ThemeEditorRecentColors: StoryObj = scene({
  steps: [
    drawer('theme-editor'),
    click('[data-testid="theme-new"]'),
    click('[data-testid="theme-generate"]'),
    wait(300),
    focus('[data-testid="theme-color-primary"]'),
    fill('[data-testid="theme-color-primary"]', '#ff8800'),
    focus('[data-testid="theme-color-secondary"]'),
    focus('[data-testid="theme-color-primary"]'),
    fill('[data-testid="theme-color-primary"]', '#00aa55'),
    focus('[data-testid="theme-color-secondary"]'),
    focus('[data-testid="theme-color-primary"]'),
    fill('[data-testid="theme-color-primary"]', '#3366ff'),
    focus('[data-testid="theme-color-secondary"]'),
    focus('[data-testid="theme-color-primary"]'),
    fill('[data-testid="theme-color-primary"]', '#cc3399'),
    focus('[data-testid="theme-color-secondary"]'),
    focus('[data-testid="theme-color-primary"]'),
    fill('[data-testid="theme-color-primary"]', '#ffcc00'),
    focus('[data-testid="theme-color-secondary"]'),
    focus('[data-testid="theme-color-primary"]'),
    fill('[data-testid="theme-color-primary"]', '#00cccc'),
    focus('[data-testid="theme-color-secondary"]'),
    focus('[data-testid="theme-color-primary"]'),
    fill('[data-testid="theme-color-primary"]', '#9933ff'),
    focus('[data-testid="theme-color-secondary"]'),
    focus('[data-testid="theme-color-primary"]'),
    fill('[data-testid="theme-color-primary"]', '#ff3333'),
    focus('[data-testid="theme-color-secondary"]'),
    click('[data-testid="theme-color-swatch-secondary"]'),
    wait(200)
  ]
});

/** The New theme form open, so `shot` and `layout:check` can reach it. */
export const ThemeEditorNewTheme: StoryObj = scene({
  steps: [drawer('theme-editor'), click('[data-testid="theme-new"]'), wait(200)]
});

/** The New theme form with More options open on hand-picked colours. */
export const ThemeEditorNewThemeOptions: StoryObj = scene({
  steps: [
    drawer('theme-editor'),
    click('[data-testid="theme-new"]'),
    wait(200),
    click('[data-testid="theme-more-options"] summary'),
    wait(100),
    click('[data-testid="theme-accent"] [role="combobox"]'),
    click('[data-testid="theme-accent-option-custom"]'),
    click('[data-testid="theme-surfaces"] [role="combobox"]'),
    click('[data-testid="theme-surfaces-option-custom"]'),
    click('[data-testid="theme-text"] [role="combobox"]'),
    click('[data-testid="theme-text-option-custom"]'),
    wait(200)
  ]
});

/** The New theme form on Light, clicked so the headless dark preference does not apply. */
export const ThemeEditorNewThemeLight: StoryObj = scene({
  themeId: 'paper',
  steps: [
    drawer('theme-editor'),
    click('[data-testid="theme-new"]'),
    wait(200),
    click('[data-testid="theme-base-light"]'),
    wait(200)
  ]
});

/** The drawer on `paper`, where the selection wash nearly disappears. */
export const ThemeEditorLight: StoryObj = scene({
  themeId: 'paper',
  steps: [drawer('theme-editor')]
});

/** A new theme whose save fails: the error toast, and the draft still there to save again. */
export const ThemeEditorSaveFailed: StoryObj = scene({
  world: { 'themes.create': mockError('SQLITE_FULL: database or disk is full') },
  // The controller logs the failure it shows.
  expectedErrors: ['Failed to save theme'],
  steps: [
    drawer('theme-editor'),
    click('[data-testid="theme-new"]'),
    click('[data-testid="theme-generate"]'),
    wait(300),
    click('[data-testid="theme-editor-save"]'),
    waitFor('[data-testid="toast-error"]'),
    wait(300)
  ]
});

/** The same failure on a light draft: the draft paints the app, so the base must be Light. */
export const ThemeEditorSaveFailedLight: StoryObj = scene({
  themeId: 'paper',
  world: { 'themes.create': mockError('SQLITE_FULL: database or disk is full') },
  expectedErrors: ['Failed to save theme'],
  steps: [
    drawer('theme-editor'),
    click('[data-testid="theme-new"]'),
    wait(200),
    click('[data-testid="theme-base-light"]'),
    click('[data-testid="theme-generate"]'),
    wait(300),
    click('[data-testid="theme-editor-save"]'),
    waitFor('[data-testid="toast-error"]'),
    wait(300)
  ]
});

/** The AI activity trail, with nothing waiting on a decision. */
export const AiActivity: StoryObj = scene({
  world: { 'mcp.getSettings': MCP_SETTINGS_ON, 'mcp.getActivity': MCP_ACTIVITY },
  steps: [drawer('mcp-activity')]
});

/** A destructive query on a protected collection: every part of the card live. */
export const ApprovalWaiting: StoryObj = scene({
  world: {
    'mcp.getSettings': MCP_SETTINGS_ON,
    'mcp.listPendingApprovals': PENDING_APPROVALS,
    'mcp.getActivity': MCP_ACTIVITY
  },
  steps: [command('mcp.focusApprovals')]
});

/** Opening a second drawer swaps out the first. */
export const OpeningASecondDrawerSwaps: StoryObj = scene({
  world: { 'mcp.getSettings': MCP_SETTINGS_ON, 'mcp.listPendingApprovals': NO_APPROVALS },
  steps: [drawer('mcp-activity'), drawer('theme-editor')]
});
