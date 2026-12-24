export interface TelemetryProvider {
  /** Initialize the provider with a project token. */
  init(token: string): void;

  /** Identify a device/user with an anonymous ID and optional properties. */
  identify(deviceId: string, properties?: Record<string, unknown>): void;

  track(event: string, properties?: Record<string, unknown>): void;

  /** Flush any buffered events. */
  flush(): Promise<void>;

  /** Graceful shutdown — flush and release resources. */
  shutdown(): Promise<void>;
}
