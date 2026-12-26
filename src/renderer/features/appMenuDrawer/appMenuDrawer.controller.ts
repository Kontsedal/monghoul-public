/**
 * The App Menu drawer: About, Preferences, the UI debloater and the update check. Mounted always,
 * so the reset-on-close is an effect over the open state. Only writes whose read has a second
 * consumer invalidate; the date format also goes to the result viewers' module store.
 */

import { computed, createQuery, defineController, signal } from '@kontsedal/olas-core';
import { scanOffersOffQuery } from '@renderer/data/queries/databaseMap';
import { bindFor } from '@renderer/data/queries/rootQueries';
import {
  getAutoSchemaAnalysisQuery,
  getAutoUpdateEnabledQuery,
  getDateDisplayFormatQuery,
  getSchemaSampleSizeQuery,
  getSecretsStatusQuery,
  getTelemetryEnabledQuery,
  getTipsEnabledQuery
} from '@renderer/data/queries/uiState';
import {
  CHART_VIEW_FEATURE_ID,
  type EngineFilter,
  FEATURE_REGISTRY
} from '@renderer/featureVisibility/featureRegistry';
import {
  chooseRememberPasswords,
  type RememberPasswords
} from '@renderer/platform/secretsFallback/passwordStorage';
import {
  checkForUpdates,
  installPendingUpdate,
  loadInstallChannel,
  resetLastCheck,
  updaterState
} from '@renderer/platform/updater';
import type { DrawerId } from '@renderer/platform/viewTypes';
import {
  type DateDisplayFormat,
  isDateDisplayFormat,
  setCurrentDateDisplayFormat
} from '@renderer/utils/dateDisplayText';
import { INSTALL_CHANNEL_LABELS, isStoreChannel } from '@shared/installChannel';
import type { AppMenuTab, SecretsProtection, UpdateCheckStatus } from './appMenuDrawer.types';

const GITHUB_URL = 'https://github.com/Kontsedal/monghoul-public';

/** A public discussion thread, so the site may quote what authors post under their names. */
const FEEDBACK_URL = 'https://github.com/Kontsedal/monghoul-public/discussions/2';

/** This drawer's id in `DrawerContext`'s stack. */
const DRAWER_ID: DrawerId = 'app-menu';

/** How long 'up-to-date' / 'error' stay on screen before falling back to 'idle'. */
const TRANSIENT_RESET_MS = 4000;

/** Non-chart views, one set for every engine; at least one stays enabled. */
const NON_CHART_RESULT_VIEW_IDS = FEATURE_REGISTRY.filter(
  (f) => f.group === 'Result views' && f.id !== CHART_VIEW_FEATURE_ID
).map((f) => f.id);

export const appMenuDrawerController = defineController((ctx) => {
  const version = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'dev';
  const activeTab = signal<AppMenuTab>('general');
  /** The Interface page's engine filter. Kept while the app runs, not stored. */
  const interfaceEngine = signal<EngineFilter>('all');

  // `local<Name>` is the optimistic override the toggle writes, and
  // `override ?? server ?? default` is the coalescing: it is already override-over-seed, so no
  // seeding effect is needed.
  const telemetrySub = createQuery(ctx, getTelemetryEnabledQuery, { key: () => [] });
  const localTelemetry = signal<boolean | null>(null);
  const telemetryEnabled = computed(() => localTelemetry.value ?? telemetrySub.data.value ?? false);

  /** Where the secrets key lives, said plainly: the OS keychain, or derived from the same file. */
  const secretsSub = createQuery(ctx, getSecretsStatusQuery, { key: () => [] });
  const secretsProtection = computed<SecretsProtection>(() => {
    const status = secretsSub.data.value;
    if (!status) return 'unknown';
    // The two read-only states are told apart, because only one of them can still save a new
    // credential and the sentence the user needs is different for each.
    if (status.state === 'degraded') return 'unreadable';
    if (status.state === 'mismatch') return 'foreign';
    // A keychain key meeting unreadable values, or an unfinished sweep. Gated on the source, so a
    // weak key keeps its reduced-protection warning.
    if (status.pendingSecrets > 0) return status.source === 'keychain' ? 'unswept' : 'device';
    if (status.source === 'keychain' && status.unreadableSecrets > 0) return 'partial';
    return status.source === 'keychain' ? 'keychain' : 'device';
  });

  /**
   * On a device with no credential store, what a typed database password does. The question not
   * yet answered keeps passwords for the session, so it reads as that. Null with a key.
   */
  const rememberPasswords = computed<RememberPasswords | null>(() => {
    const fallback = secretsSub.data.value?.fallback;
    if (!fallback) return null;
    return fallback === 'stored' ? 'stored' : 'session';
  });

  async function onRememberPasswordsChange(choice: RememberPasswords): Promise<void> {
    if (choice === rememberPasswords.peek()) return;
    const stored = secretsSub.data.peek()?.storedPasswords ?? 0;
    await chooseRememberPasswords(ctx.deps, choice, stored).catch((error: unknown) =>
      persistFailed('where passwords are kept', error, () => {})
    );
  }

  const tipsSub = createQuery(ctx, getTipsEnabledQuery, { key: () => [] });
  const localTips = signal<boolean | null>(null);
  const tipsEnabled = computed(() => localTips.value ?? tipsSub.data.value ?? true);

  // The offer to scan a database for its map: on unless switched off.
  const scanOffersSub = createQuery(ctx, scanOffersOffQuery, { key: () => [] });
  const localScanOffers = signal<boolean | null>(null);
  const scanOffersEnabled = computed(() => {
    const stored = scanOffersSub.data.value;
    return localScanOffers.value ?? (stored ? !stored.off : true);
  });

  const autoUpdateSub = createQuery(ctx, getAutoUpdateEnabledQuery, { key: () => [] });
  const localAutoUpdate = signal<boolean | null>(null);
  const autoUpdateEnabled = computed(
    () => localAutoUpdate.value ?? autoUpdateSub.data.value ?? true
  );

  const autoSchemaSub = createQuery(ctx, getAutoSchemaAnalysisQuery, { key: () => [] });
  const localAutoSchema = signal<boolean | null>(null);
  const autoSchemaEnabled = computed(
    () => localAutoSchema.value ?? autoSchemaSub.data.value ?? true
  );

  const schemaSampleSizeSub = createQuery(ctx, getSchemaSampleSizeQuery, { key: () => [] });
  const localSampleSize = signal<number | null>(null);
  const schemaSampleSize = computed(
    () => localSampleSize.value ?? schemaSampleSizeSub.data.value ?? 50
  );

  // The server stores this as a bare string, so the union is re-checked here; an unrecognised
  // value falls back to 'iso'.
  const dateFormatSub = createQuery(ctx, getDateDisplayFormatQuery, { key: () => [] });
  const localDateFormat = signal<DateDisplayFormat | null>(null);
  const dateDisplayFormat = computed<DateDisplayFormat>(() => {
    const stored = dateFormatSub.data.value;
    return localDateFormat.value ?? (isDateDisplayFormat(stored) ? stored : 'iso');
  });

  /** Revert the optimistic switch and toast why. */
  function persistFailed(label: string, error: unknown, revert: () => void): void {
    revert();
    const message = error instanceof Error ? error.message : 'Unknown error';
    ctx.deps.toast.error(`Failed to save ${label}`, { detail: message });
  }

  function onToggleTelemetry(): void {
    const next = !telemetryEnabled.value;
    localTelemetry.set(next);
    // The server also tracks a TELEMETRY_DISABLED event and toggles the telemetry client
    // (`sidecar/workspace/workspace.ts`), so a bare persist preserves all of it. No invalidate —
    // the optimistic `localTelemetry` is the truth.
    void ctx.deps.trpc.uiState.setTelemetryEnabled
      .mutate({ enabled: next })
      .catch((error) =>
        persistFailed('the telemetry setting', error, () => localTelemetry.set(!next))
      );
  }

  function onToggleTips(): void {
    const next = !tipsEnabled.value;
    localTips.set(next);
    // No invalidate — the optimistic `localTips` is the drawer's truth, and `TipProvider`'s own
    // read has never refreshed on a mid-session toggle.
    void ctx.deps.trpc.uiState.setTipsEnabled
      .mutate({ enabled: next })
      .catch((error) => persistFailed('the tips setting', error, () => localTips.set(!next)));
  }

  function onToggleScanOffers(): void {
    const next = !scanOffersEnabled.value;
    localScanOffers.set(next);
    void ctx.deps.trpc.databaseMap.setOffersOff
      .mutate({ off: !next })
      .catch((error) =>
        persistFailed('the scan offer setting', error, () => localScanOffers.set(!next))
      );
  }

  function onToggleAutoUpdate(): void {
    const next = !autoUpdateEnabled.value;
    localAutoUpdate.set(next);
    // No invalidate — `useAutoUpdater` reads this once at startup (its `checkedRef` latch), so a
    // mid-session toggle never needs to reach the other reader.
    void ctx.deps.trpc.uiState.setAutoUpdateEnabled
      .mutate({ enabled: next })
      .catch((error) =>
        persistFailed('the auto-update setting', error, () => localAutoUpdate.set(!next))
      );
  }

  function onToggleAutoSchema(): void {
    const next = !autoSchemaEnabled.value;
    localAutoSchema.set(next);
    // Invalidate on success — QueryTab + NoConnections also read this, and a stale copy would
    // show. A two-argument `then`, not `.then().catch()`: the rejection handler belongs to the
    // MUTATE, and a failed invalidate must not roll the switch back.
    void ctx.deps.trpc.uiState.setAutoSchemaAnalysis.mutate({ enabled: next }).then(
      () => bindFor(ctx.deps.trpc, getAutoSchemaAnalysisQuery).invalidate(),
      (error) => persistFailed('the auto schema setting', error, () => localAutoSchema.set(!next))
    );
  }

  function onSchemaSampleSizeChange(size: number): void {
    const previous = localSampleSize.peek();
    localSampleSize.set(size);
    void ctx.deps.trpc.uiState.setSchemaSampleSize.mutate({ size }).then(
      () => bindFor(ctx.deps.trpc, getSchemaSampleSizeQuery).invalidate(),
      (error) => persistFailed('the schema sample size', error, () => localSampleSize.set(previous))
    );
  }

  /** Three channels, in this order — see the header. */
  function onDateDisplayFormatChange(format: DateDisplayFormat): void {
    const previousFormat = localDateFormat.peek() ?? dateDisplayFormat.peek();
    localDateFormat.set(format);
    setCurrentDateDisplayFormat(format);
    // Invalidate on success — `useSyncDateDisplayFormat` also reads this. The module store above
    // already re-rendered the viewers; the invalidate freshens the other reader's copy.
    void ctx.deps.trpc.uiState.setDateDisplayFormat.mutate({ format }).then(
      () => bindFor(ctx.deps.trpc, getDateDisplayFormatQuery).invalidate(),
      (error) =>
        persistFailed('the date format', error, () => {
          localDateFormat.set(previousFormat);
          // The module store fanned the change out to every viewer already, so it has to come
          // back too, or the app would keep rendering a format it did not save.
          setCurrentDateDisplayFormat(previousFormat ?? 'iso');
        })
    );
  }

  /**
   * From `platform/updater.ts`, the one checker. `available` outranks transient results; an install is
   * its own state, since the banner can run it, and a failed one retries the install.
   */
  const updateCheckStatus = computed<UpdateCheckStatus>(() => {
    if (updaterState.installing.value) return 'installing';
    if (updaterState.lastCheck.value === 'error') return 'error';
    if (updaterState.availableUpdate.value) {
      return updaterState.installError.value ? 'install-failed' : 'available';
    }
    return updaterState.lastCheck.value;
  });
  const foundVersion = computed<string | null>(
    () => updaterState.availableUpdate.value?.version ?? null
  );

  // A store build shows no update row and no auto-update switch.
  void loadInstallChannel({ updater: ctx.deps.updater });
  const updatesFromStore = computed(() => isStoreChannel(updaterState.managedBy.value));

  function onCheckForUpdates(): Promise<void> {
    return checkForUpdates({ updater: ctx.deps.updater });
  }

  function onInstallUpdate(): Promise<void> {
    return installPendingUpdate({ updater: ctx.deps.updater });
  }

  /** Auto-reset the transient statuses; the cleanup cancels the previous run's timer. */
  ctx.effect(() => {
    const status = updateCheckStatus.value;
    if (status !== 'up-to-date' && status !== 'error') return undefined;
    const timer = setTimeout(resetLastCheck, TRANSIENT_RESET_MS);
    return () => clearTimeout(timer);
  });

  /** Reset the update status on close, so a reopen never shows an old verdict. */
  ctx.effect(() => {
    if (ctx.deps.drawer.isOpen(DRAWER_ID)) return;
    // Only the transient half. An update that is waiting is still waiting the next time the
    // drawer opens, and clearing it would make the button forget an install the banner still
    // offers.
    resetLastCheck();
  });

  // The `window.open` fallback lives inside `openerService.openUrl` — a controller has no
  // business touching `window`, and every other caller gets the fallback for free.
  const onOpenGitHub = (): Promise<void> => ctx.deps.opener.openUrl(GITHUB_URL);
  const onOpenFeedback = (): Promise<void> => ctx.deps.opener.openUrl(FEEDBACK_URL);

  /** What the button does; findings go to `updateStatusLabel` beside it. */
  const updateButtonLabel = computed(() => {
    switch (updateCheckStatus.value) {
      case 'checking':
        return 'Checking...';
      case 'available':
        return updaterState.availableUpdate.value?.manual
          ? `Download v${foundVersion.value}`
          : `Install v${foundVersion.value}`;
      case 'installing':
        return 'Installing...';
      case 'install-failed':
        return `Retry v${foundVersion.value}`;
      case 'up-to-date':
      case 'error':
        return 'Check Again';
      default:
        return 'Check for Updates';
    }
  });

  /** What the updater FOUND. Empty when it has nothing to report — before a check, or during one. */
  const updateStatusLabel = computed(() => {
    switch (updateCheckStatus.value) {
      case 'up-to-date':
        return 'Up to date';
      case 'error':
        return 'Check failed';
      case 'install-failed':
        return 'Install failed';
      // Not a finding about a version, but it belongs here rather than on the button for the same
      // reason the other two do: the button says what pressing it does, and here nothing does.
      case 'managed': {
        const channel = updaterState.managedBy.value;
        return `Updates come from ${channel ? INSTALL_CHANNEL_LABELS[channel] : 'your package manager'}`;
      }
      default:
        return '';
    }
  });

  const updateButtonColor = computed<string | undefined>(() => {
    switch (updateCheckStatus.value) {
      case 'up-to-date':
        return 'var(--color-success)';
      case 'available':
        return 'var(--color-info)';
      case 'error':
      case 'install-failed':
        return 'var(--color-error)';
      default:
        return undefined;
    }
  });

  /** Every feature's visibility, a moving value so the bridge re-renders a toggled row. */
  const featureVisibility = computed<Record<string, boolean>>(() => {
    const map: Record<string, boolean> = {};
    for (const feature of FEATURE_REGISTRY) {
      map[feature.id] = ctx.deps.features.isVisible(feature.id);
    }
    return map;
  });

  return {
    version,
    activeTab,

    // Update
    updatesFromStore,
    updateCheckStatus,
    foundVersion,
    updateButtonLabel,
    updateStatusLabel,
    updateButtonColor,
    onCheckForUpdates,
    onInstallUpdate,

    // Preferences — reads
    secretsProtection,
    rememberPasswords,
    onRememberPasswordsChange,
    telemetryEnabled,
    tipsEnabled,
    scanOffersEnabled,
    autoUpdateEnabled,
    autoSchemaEnabled,
    schemaSampleSize,
    dateDisplayFormat,

    // Preferences — writes
    onToggleTelemetry,
    onToggleTips,
    onToggleScanOffers,
    onToggleAutoUpdate,
    onToggleAutoSchema,
    onSchemaSampleSizeChange,
    onDateDisplayFormatChange,

    // External links
    onOpenGitHub,
    onOpenFeedback,

    // Interface debloater
    featureVisibility,
    interfaceEngine,
    isFeatureVisible: (id: string) => ctx.deps.features.isVisible(id),
    setFeatureVisible: (id: string, visible: boolean) => ctx.deps.features.setVisible(id, visible),
    /** False => the feature's toggle is locked on (the last visible non-chart result view). */
    canHideFeature(id: string): boolean {
      if (!NON_CHART_RESULT_VIEW_IDS.includes(id)) return true;
      return NON_CHART_RESULT_VIEW_IDS.some(
        (other) => other !== id && ctx.deps.features.isVisible(other)
      );
    }
  };
});
