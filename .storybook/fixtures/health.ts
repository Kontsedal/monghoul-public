/**
 * The sidecar's health, as a scene sets it. The banner above the app (`ServerHealthBanner`) draws
 * only when three probes in a row fail, so a world needs to say whether the probe answers and how
 * soon the loop probes.
 *
 * It is a world seam of its own, not a tRPC route: the probe is a raw `fetch` that bypasses the
 * client on purpose (`HealthService` in `platform/services/platform.ts`). `decorators.tsx` turns this
 * into the `health` and `platform` deps of the story's root. A scene that sets none gets
 * `HEALTHY`, which is what every other scene shows: the probe answers and nothing is drawn.
 */

import type { HealthCadence } from '@renderer/platform/services/platform';

export type HealthFixture = {
  /** What every probe answers. */
  alive: boolean;
  /** The shell reported that the background service exited, before the scene starts. */
  stopped?: boolean;
  /** Replaces a real wait of the loop. A scene of a dead sidecar needs short ones. */
  cadence?: Partial<HealthCadence>;
};

/** The probe answers, with the real waits: the loop first probes after 10 s and finds nothing. */
export const HEALTHY: HealthFixture = { alive: true };

/**
 * No probe answers. The waits are 50 ms, so the third failure lands about 150 ms after the app
 * mounts and the banner is dead long before a scene's first step runs. With the real waits the
 * banner would turn dead after 20 s, and a shot settles in about 900 ms.
 */
export const SERVER_DOWN: HealthFixture = {
  alive: false,
  cadence: { bootstrapMs: 50, healthyMs: 50, unhealthyMs: 50 }
};

/** The shell reported that the background service exited: the banner shows the stop at once. */
export const SERVER_STOPPED: HealthFixture = { alive: false, stopped: true };
