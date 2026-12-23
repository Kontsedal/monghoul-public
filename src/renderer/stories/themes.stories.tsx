/**
 * The same window in every built-in theme. A hardcoded colour shows up as the one shot that did not
 * change; `bun run shot 'Themes/*'` is the check. The palettes come from the app's
 * `getDefaultTheme()`.
 *
 * The theme travels as `parameters.themeId`, because a story cannot set a Storybook global
 * (`theme-toolbar.tsx`). One export per theme, by id: Storybook indexes named exports statically,
 * so a loop would name every story `Theme 3`. `storiesRender.client.test.tsx` fails when this list and the
 * app's themes disagree.
 */

import type { Meta, StoryObj } from '@storybook/react';
import { HERO } from '../../../.storybook/fixtures/workspaces';
import { fullscreen, scene } from '../../../.storybook/story';

// `excludeStories` because CSF treats EVERY named export as a story — without it the id list at
// the bottom of this file would be indexed as a thirteenth theme and render nothing.
const meta: Meta = { title: 'Themes', excludeStories: ['THEME_STORY_IDS'], ...fullscreen };
export default meta;

/** `scene({ themeId })` already points the sidecar's theme reads at it — see `fixtures/index.ts`. */
// The hero's five-line query over a table, not the default one-line find: a one-line find leaves a
// third of the window an empty editor, and a theme's syntax colours are half of what a reader
// compares.
const themeStory = (themeId: string): StoryObj => scene({ themeId, workspace: HERO });

export const MonghoulDark: StoryObj = themeStory('monghoul-dark');
export const MonghoulLight: StoryObj = themeStory('monghoul-light');
export const MidnightOcean: StoryObj = themeStory('midnight-ocean');
export const RosePine: StoryObj = themeStory('rose-pine');
export const NordAurora: StoryObj = themeStory('nord-aurora');
export const EmberGlow: StoryObj = themeStory('ember-glow');
export const CatppuccinMocha: StoryObj = themeStory('catppuccin-mocha');
export const Sandstone: StoryObj = themeStory('sandstone');
export const ArcticLight: StoryObj = themeStory('arctic-light');
export const PlumMist: StoryObj = themeStory('plum-mist');
export const Ink: StoryObj = themeStory('ink');
export const Paper: StoryObj = themeStory('paper');

/**
 * The ids above, in order — exported so the test that guards this file against a new theme can
 * compare it with `getBuiltInThemes()` rather than counting exports and hoping.
 */
export const THEME_STORY_IDS = [
  'monghoul-dark',
  'monghoul-light',
  'midnight-ocean',
  'rose-pine',
  'nord-aurora',
  'ember-glow',
  'catppuccin-mocha',
  'sandstone',
  'arctic-light',
  'plum-mist',
  'ink',
  'paper'
];
