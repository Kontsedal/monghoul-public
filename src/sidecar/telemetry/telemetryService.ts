import os from 'node:os';
import { logger } from '../platform/logger';
import { MixpanelProvider } from './providers/mixpanelProvider';
import { NoopProvider } from './providers/noopProvider';
import type { TelemetryProvider } from './types';

// Global singleton for convenient access from anywhere in the sidecar.
let _instance: TelemetryService | null = null;

/** Get the global TelemetryService instance. Safe to call before init (returns noop). */
export function getTelemetry(): TelemetryService {
  if (!_instance) {
    // Return a noop-like stub that won't crash
    _instance = new TelemetryService(
      { token: '' },
      {
        getDeviceId: async () => '',
        ensureDeviceId: async () => '',
        getFingerprint: () => '',
        isTelemetryEnabled: async () => false,
        setTelemetryEnabled: async () => {},
        getAppVersion: () => '0.0.0',
        getDistributionChannel: () => 'direct'
      }
    );
  }
  return _instance;
}

export interface TelemetryConfig {
  token: string;
  provider?: 'mixpanel' | 'noop';
}

export interface TelemetryDeps {
  getDeviceId: () => Promise<string>;
  ensureDeviceId: () => Promise<string>;
  getFingerprint: () => string;
  isTelemetryEnabled: () => Promise<boolean>;
  setTelemetryEnabled: (enabled: boolean) => Promise<void>;
  getAppVersion: () => string;
  /** Where this copy came from (`distributionChannel()`), computed once at start. */
  getDistributionChannel: () => string;
}

/** The one telemetry entry point; no other file imports a provider. */
export class TelemetryService {
  private provider: TelemetryProvider;
  private deps: TelemetryDeps;
  private initialized = false;
  private enabled = false;
  private sessionId: string = crypto.randomUUID();
  /** Install age and boot number on every event; null until `recordLaunch`, never a fake zero. */
  private lifecycle: { days_since_install: number; launch_number: number } | null = null;
  /** Pushed by the renderer, which already computes light or dark; null until then. */
  private theme: { theme: string; theme_mode: 'light' | 'dark' } | null = null;

  constructor(config: TelemetryConfig, deps: TelemetryDeps) {
    this.deps = deps;
    _instance = this;

    if (!config.token) {
      this.provider = new NoopProvider();
      logger.debug('Telemetry disabled — no token configured');
      return;
    }

    switch (config.provider ?? 'mixpanel') {
      case 'mixpanel':
        this.provider = new MixpanelProvider();
        break;
      default:
        this.provider = new NoopProvider();
    }

    this.provider.init(config.token);
  }

  /** Check opt-in and identify the device, once the models are ready. */
  async init(): Promise<void> {
    try {
      this.enabled = await this.deps.isTelemetryEnabled();
      if (!this.enabled) {
        logger.debug('Telemetry disabled by user preference');
        return;
      }

      // The shell's hash of the machine id; with none, the random id kept in the store.
      const fingerprint = this.deps.getFingerprint();
      const identityId = fingerprint || (await this.deps.ensureDeviceId());
      this.provider.identify(identityId, {
        os: os.platform(),
        os_version: os.release(),
        arch: os.arch(),
        app_version: this.deps.getAppVersion(),
        distribution_channel: this.deps.getDistributionChannel()
      });

      this.initialized = true;
      logger.debug('Telemetry initialized');
    } catch (err) {
      logger.warn({ err }, 'Telemetry initialization failed');
    }
  }

  /** Adds app version, OS, channel and session; a no-op when disabled. */
  track(event: string, properties?: Record<string, unknown>): void {
    if (!this.initialized || !this.enabled) return;

    try {
      this.provider.track(event, {
        app_version: this.deps.getAppVersion(),
        distribution_channel: this.deps.getDistributionChannel(),
        os: os.platform(),
        session_id: this.sessionId,
        ...(this.lifecycle ?? {}),
        ...(this.theme ?? {}),
        ...properties
      });
    } catch (err) {
      logger.debug({ err, event }, 'Telemetry track failed');
    }
  }

  /** Called on every theme resolve; stored even while telemetry is off. */
  setThemeContext(theme: string, mode: 'light' | 'dark'): void {
    this.theme = { theme, theme_mode: mode };
  }

  async setEnabled(enabled: boolean): Promise<void> {
    await this.deps.setTelemetryEnabled(enabled);
    this.enabled = enabled;

    if (enabled && !this.initialized) {
      await this.init();
    }

    logger.info({ enabled }, 'Telemetry preference updated');
  }

  setLifecycle(installedAt: Date, launchNumber: number): void {
    const days = Math.max(0, Math.floor((Date.now() - installedAt.getTime()) / 86_400_000));
    this.lifecycle = { days_since_install: days, launch_number: launchNumber };
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  getSessionId(): string {
    return this.sessionId;
  }

  async shutdown(): Promise<void> {
    // `app:shutdown` is reported next boot from `ui_state`, since a send at exit loses the race.
    await this.provider.flush();
    await this.provider.shutdown();
    this.initialized = false;
  }
}
