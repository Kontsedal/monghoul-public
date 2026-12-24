import type { TelemetryProvider } from '../types';

/**
 * No-op telemetry provider. Used when telemetry is disabled or no token is configured.
 */
export class NoopProvider implements TelemetryProvider {
  init(): void {}
  identify(): void {}
  track(): void {}
  async flush(): Promise<void> {}
  async shutdown(): Promise<void> {}
}
