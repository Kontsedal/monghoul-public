/** The app shell's three regions in different arrangements, where layout regressions show. */

import { ALL_TIP_KEYS } from '@renderer/features/tips/tipRegistry';
import type { Meta, StoryObj } from '@storybook/react';
import {
  profileRoutesOf,
  RUNNING_OPERATIONS,
  SETTLED_OPERATIONS,
  settledOperationPushes
} from '../../../.storybook/fixtures';
import { PRODUCTION } from '../../../.storybook/fixtures/connections';
import { SERVER_DOWN, SERVER_STOPPED } from '../../../.storybook/fixtures/health';
import {
  ACTIVE_TAB_ID,
  AI_TABS,
  DEFAULT_WORKSPACE,
  MANY_TABS,
  NO_TABS,
  SPLIT_HORIZONTAL,
  SPLIT_VERTICAL
} from '../../../.storybook/fixtures/workspaces';
import { type Emit, NEVER_RESOLVE } from '../../../.storybook/mocks/trpc';
import { click, command, fill, press, rightClick, wait, waitFor } from '../../../.storybook/scene';
import { fullscreen, scene } from '../../../.storybook/story';

const meta: Meta = { title: 'Workspace', ...fullscreen };
export default meta;

/** The ordinary state: a connection tree, three tabs, a finished query. */
export const Default: StoryObj = scene();

/** A first launch: the sidebar's empty state replaces the workspace. */
export const FirstRun: StoryObj = scene({
  world: {
    ...profileRoutesOf([]),
    'connectionTree.getConnectionStatuses': {},
    'providerCatalog.listPins': [],
    'favoriteQueries.getAll': [],
    'sidebarTree.getBySection': [],
    /* Tips on, as on a fresh install, with every tip pre-dismissed so none can show. */
    'uiState.getTipsEnabled': true,
    'uiState.getDismissedTips': [...ALL_TIP_KEYS]
  }
});

/** The sidecar died: the banner offers Restart App; short probe waits make it fast. */
export const ServerDown: StoryObj = scene({
  health: SERVER_DOWN,
  steps: [waitFor('[data-testid="server-health-banner"]')]
});

/** After Restart App: "Restarting...". */
export const ServerRestarting: StoryObj = scene({
  health: SERVER_DOWN,
  steps: [click('[data-testid="server-health-banner"] button')]
});

/** The shell reported that the background service exited: the banner offers Restart Monghoul. */
export const ServerStopped: StoryObj = scene({
  health: SERVER_STOPPED,
  steps: [waitFor('[data-testid="server-health-banner"]')]
});

/** The first-connection tip; the scene waits for the bar, which shows 2 s after the ask. */
export const TipShown: StoryObj = scene({
  world: {
    ...profileRoutesOf([PRODUCTION]),
    'uiState.getTipsEnabled': true,
    'uiState.getDismissedTips': ALL_TIP_KEYS.filter((key) => key !== 'first-connection')
  },
  steps: [waitFor('[data-testid="tip-bar"]')]
});

/** Boot, with the three shell reads still in flight. */
export const Loading: StoryObj = scene({
  world: {
    'workspace.getShell': NEVER_RESOLVE,
    'providerProfiles.list': NEVER_RESOLVE,
    'uiState.get': NEVER_RESOLVE
  }
});

/** Connections exist, but the panel has nothing open. */
export const NoTabsOpen: StoryObj = scene({ workspace: NO_TABS });

/** The sidebar hidden through its command. */
export const SidebarHidden: StoryObj = scene({ steps: [command('sidebar.toggle')] });

/** Two panels side by side. */
export const SplitHorizontally: StoryObj = scene({ workspace: SPLIT_HORIZONTAL });

/** Two named panels, stacked. */
export const SplitVertically: StoryObj = scene({ workspace: SPLIT_VERTICAL });

/** Ten tabs of five kinds overflowing the strip. */
export const CrowdedTabStrip: StoryObj = scene({ workspace: MANY_TABS });

/** The "All tabs" menu. */
export const AllTabsMenu: StoryObj = scene({
  workspace: MANY_TABS,
  steps: [click('button[aria-label="All tabs"]')]
});

/** The "All tabs" menu searched, the highlight moved. */
export const AllTabsMenuSearch: StoryObj = scene({
  workspace: MANY_TABS,
  steps: [
    click('button[aria-label="All tabs"]'),
    wait(50),
    fill('input[aria-label="Find a tab"]', 'orders'),
    press('[data-testid="tab-switcher"]', 'ArrowDown')
  ]
});

/** The tab menu with AI tabs: "Close 3 AI Tabs" counts the whole window. */
export const TabMenuWithAiTabs: StoryObj = scene({
  workspace: AI_TABS,
  steps: [rightClick('[data-testid="tab-tab-mine"]')]
});

/** The rename box through CDP key events, which happy-dom cannot imitate. */
export const TabRename: StoryObj = scene({
  workspace: DEFAULT_WORKSPACE,
  steps: [
    rightClick(`[data-testid="tab-${ACTIVE_TAB_ID}"]`),
    // The descendant `button`, not the testid itself: `menu-item-*` is on the row WRAPPER, and
    // the `role="menuitem"` control is inside it — clicking the wrapper does nothing at all.
    click('[data-testid="menu-item-rename"] button')
  ]
});

/** Three operations in flight, one of them indeterminate — the footer at its busiest. */
export const BusyFooter: StoryObj = scene({
  world: { 'operations.listOperations': RUNNING_OPERATIONS }
});

/**
 * The footer's operations after three runs ended: a write with no answer (Unknown outcome), a
 * stopped export (Cancelled) and a failed import, each with its word and its shape.
 */
export const FooterVerdicts: StoryObj = scene({
  world: {
    'operations.listOperations': SETTLED_OPERATIONS,
    'system.onTaskEvent': settledOperationPushes
  },
  steps: [wait(300), click('[data-testid="footer-operations-btn"]')]
});

/** An OIDC sign-in waiting in the browser, shown by a toast. */
export const OidcSignInWaiting: StoryObj = scene({
  world: {
    'system.onTaskEvent': (emit: Emit) => {
      const timer = setTimeout(
        () =>
          emit({
            type: 'oidcSignIn:started',
            payload: {
              signInId: 'sign-in-scene',
              connectionId: PRODUCTION.id,
              operationId: 'op-connect-scene',
              authorizationUrl: 'https://login.corp.example/oauth2/authorize?client_id=monghoul',
              providerHost: 'login.corp.example'
            }
          }),
        200
      );
      return () => clearTimeout(timer);
    }
  },
  steps: [waitFor('[data-testid="toast-secondary-action"]')]
});
