import { createHash } from 'node:crypto';
import type { Mixpanel } from 'mixpanel';
import { logger } from '../../platform/logger';
import type { TelemetryProvider } from '../types';

/** One-way hash so the raw device ID never leaves the machine. */
function hashDeviceId(id: string): string {
  return createHash('sha256').update(id).digest('hex').slice(0, 32);
}

/**
 * Mixpanel telemetry provider (server-side).
 * Uses the `mixpanel` Node.js SDK which buffers and batches events.
 */
export class MixpanelProvider implements TelemetryProvider {
  private client: Mixpanel | null = null;
  private deviceId: string | null = null;

  init(token: string): void {
    try {
      // Dynamic import to avoid loading the SDK when not used
      const Mixpanel = require('mixpanel');
      this.client = Mixpanel.init(token, {
        geolocate: true
      });
      logger.debug('Mixpanel provider initialized');
    } catch (err) {
      logger.warn({ err }, 'Failed to initialize Mixpanel');
      this.client = null;
    }
  }

  identify(deviceId: string, properties?: Record<string, unknown>): void {
    if (!this.client) return;
    this.deviceId = hashDeviceId(deviceId);

    try {
      this.client.people.set(this.deviceId, {
        $name: this.deviceId,
        ...properties
      });
    } catch (err) {
      logger.debug({ err }, 'Mixpanel identify failed');
    }
  }

  track(event: string, properties?: Record<string, unknown>): void {
    if (!this.client) return;

    try {
      this.client.track(event, {
        distinct_id: this.deviceId,
        ...properties
      });
    } catch (err) {
      logger.debug({ err }, 'Mixpanel track failed');
    }
  }

  async flush(): Promise<void> {
    // Mixpanel Node.js SDK sends events immediately (HTTP) — no manual flush needed
  }

  async shutdown(): Promise<void> {
    this.client = null;
    this.deviceId = null;
  }
}
