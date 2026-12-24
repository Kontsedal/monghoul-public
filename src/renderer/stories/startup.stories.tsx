/**
 * The window when startup stopped. There is no app behind this screen: it
 * replaces the boot screen when the sidecar reports `STARTUP_FAILED`, exits, or never answers.
 *
 * So these scenes render the failure screen alone, and that is still the whole window. Its text
 * comes from the app's own `startupFailureText()`; the one fixture is the failure the host
 * forwards, in the shape of the sidecar's line. In the app the screen takes the built-in light or
 * dark theme from the system setting; here the theme toolbar or `--theme` picks it, which is how
 * `bun run shot 'Startup/*' --theme monghoul-light` checks the light one.
 */

import { startupFailureText } from '@renderer/features/startupFailure/startupFailure.helpers';
import { StartupFailureView } from '@renderer/features/startupFailure/startupFailure.view';
import type { StartupFailure } from '@renderer/platform/bridge';
import type { Meta, StoryObj } from '@storybook/react';

// Not `fullscreen` from `.storybook/story`: importing it loads `scene.tsx`, which marks the page
// as a scene with steps to wait for, and these scenes have none.
const meta: Meta = { title: 'Startup', parameters: { layout: 'fullscreen' } };
export default meta;

const DATA_DIR = 'C:\\Users\\alex\\AppData\\Roaming\\com.monghoul.app';
/** A fixed time, so the name of a store moved aside is the same in every shot. */
const NOW = new Date('2026-10-08T09:30:15.123Z');

const failureScene = (failure: StartupFailure): StoryObj => ({
  render: () => (
    <StartupFailureView text={startupFailureText(failure, NOW)} onOpenFolder={() => {}} />
  )
});

/** A later upgrade's stage failed; the backup returns to the version before it. */
export const StageFailed: StoryObj = failureScene({
  code: 'STORE_STAGE_FAILED',
  message:
    'Migration stage m01-connections-identity failed and changed nothing (no such column: provider_id).',
  backupFile: 'backups/monghoul-v2.20261007T120000000Z.from-2.0.0.db',
  appVersion: null,
  dataDir: DATA_DIR
});

/** The first launch from 1.x failed; the 1.x file is the backup. */
export const FirstLaunchFailed: StoryObj = failureScene({
  code: 'STORE_STAGE_FAILED',
  message: 'Migration stage v1-baseline failed and changed nothing (disk I/O error).',
  backupFile: 'monghoul.db',
  appVersion: null,
  dataDir: DATA_DIR
});

/** A later version upgraded this data. */
export const UnknownStage: StoryObj = failureScene({
  code: 'STORE_UNKNOWN_STAGE',
  message:
    'The store holds migration stage m02-provider-profiles, which this version does not know.',
  backupFile: 'backups/monghoul-v2.20261007T120000000Z.from-2.0.0.db',
  appVersion: '2.1.0',
  dataDir: DATA_DIR
});

/** The sidecar exited with no line of its own. */
export const ServiceStopped: StoryObj = failureScene({
  code: 'SIDECAR_EXITED',
  message: null,
  backupFile: null,
  appVersion: null,
  dataDir: DATA_DIR
});
