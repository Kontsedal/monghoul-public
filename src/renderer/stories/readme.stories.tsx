/**
 * The README's pictures. `bun run readme:shots` takes each one with a fixed window, scale and
 * WebP setting, and writes it to `assets/`. A picture there is the first thing a visitor sees, so
 * it shows the app at work on several engines, with no empty state.
 */

import type { Meta, StoryObj } from '@storybook/react';
import {
  ALL_ENGINES,
  ANALYTICS_ID,
  ANALYTICS_POSTGRESQL,
  ANALYTICS_SUMMARY,
  CONNECTION_STATUSES,
  CONNECTIONS,
  EVENTS_CH_ID,
  EVENTS_CH_SUMMARY,
  EVENTS_CLICKHOUSE,
  mixedProfileRoutes,
  SESSIONS_REDIS,
  SESSIONS_REDIS_ID,
  SESSIONS_REDIS_SUMMARY,
  SHOP_SQLITE,
  SHOP_SQLITE_ID,
  SHOP_SQLITE_SUMMARY,
  treeNode,
  UI_STATE
} from '../../../.storybook/fixtures';
import { README_HERO } from '../../../.storybook/fixtures/workspacesReadme';
import type { MockWorld } from '../../../.storybook/mocks/trpc';
import { caret, click, editorAction, focus, modal, suggest, wait } from '../../../.storybook/scene';
import { fullscreen, scene } from '../../../.storybook/story';

const meta: Meta = { title: 'Readme', ...fullscreen };
export default meta;

/**
 * The three MongoDB connections and one of each other engine, every one of them connected, with
 * Production expanded to its collections so the tree has depth.
 */
const FIVE_ENGINES: MockWorld = {
  ...mixedProfileRoutes(CONNECTIONS, [
    { summary: ANALYTICS_SUMMARY, view: ANALYTICS_POSTGRESQL },
    { summary: EVENTS_CH_SUMMARY, view: EVENTS_CLICKHOUSE },
    { summary: SHOP_SQLITE_SUMMARY, view: SHOP_SQLITE },
    { summary: SESSIONS_REDIS_SUMMARY, view: SESSIONS_REDIS }
  ]),
  'providerProfiles.providers': ALL_ENGINES,
  'connectionTree.getConnectionStatuses': {
    ...CONNECTION_STATUSES,
    [ANALYTICS_ID]: 'online',
    [EVENTS_CH_ID]: 'online',
    [SESSIONS_REDIS_ID]: 'online',
    [SHOP_SQLITE_ID]: 'online'
  },
  'uiState.get': {
    ...UI_STATE,
    expandedTreeItems: [treeNode.connection('conn-prod'), treeNode.db('conn-prod', 'shop')]
  }
};

/**
 * The hero: a MongoDB find with the field completion open, beside a PostgreSQL result drawn as a
 * chart, and the tree with all five engines.
 */
export const Hero: StoryObj = scene({
  workspace: README_HERO,
  world: FIVE_ENGINES,
  // The completion, as `Marketing/Hero` opens it: the rest of the token cleared, so the list is
  // every `shipping` field and not only the one already typed.
  steps: [caret(4, 13), editorAction('deleteWordRight'), suggest()]
});

/** The connection form's Database type list, open, with each engine and its glyph. */
export const Engines: StoryObj = scene({
  world: { 'providerProfiles.providers': ALL_ENGINES },
  steps: [
    modal('add-connection', { mode: 'add' }),
    // A scene's click is not a pointer event and moves no focus, so the Name field would keep
    // its ring under the open list. A real click moves the focus to the selector.
    focus('[data-testid="connection-database-type"] [role="combobox"]'),
    click('[data-testid="connection-database-type"] [role="combobox"]'),
    wait(200)
  ]
});
