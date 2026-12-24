/**
 * Unwraps `appMenuDrawerController`'s signals into the plain-value controller the view expects.
 * It holds **no `uiState`** — all six preferences are olas-owned, so the bridge only `use()`s the
 * controller's signals into the view contract and re-wraps the debloater accessors so the
 * `memo()`-wrapped child re-renders.
 */

import type { CtrlApi } from '@kontsedal/olas-core';
import { useValue } from '@kontsedal/olas-react';
import type { appMenuDrawerController } from '@renderer/features/appMenuDrawer/appMenuDrawer.controller';
import type {
  AppMenuDrawerController,
  AppMenuTab
} from '@renderer/features/appMenuDrawer/appMenuDrawer.types';
import type { EngineFilter } from '@renderer/featureVisibility/featureRegistry';
import type { RememberPasswords } from '@renderer/platform/secretsFallback/passwordStorage';
import { useMemo } from 'react';

type Api = CtrlApi<typeof appMenuDrawerController>;

export function useAppMenuDrawerBridge(api: Api): AppMenuDrawerController {
  const activeTab = useValue(api.activeTab);
  const updatesFromStore = useValue(api.updatesFromStore);
  const updateCheckStatus = useValue(api.updateCheckStatus);
  const foundVersion = useValue(api.foundVersion);
  const updateButtonLabel = useValue(api.updateButtonLabel);
  const updateStatusLabel = useValue(api.updateStatusLabel);
  const updateButtonColor = useValue(api.updateButtonColor);
  const secretsProtection = useValue(api.secretsProtection);
  const rememberPasswords = useValue(api.rememberPasswords);
  const telemetryChecked = useValue(api.telemetryEnabled);
  const tipsChecked = useValue(api.tipsEnabled);
  const scanOffersChecked = useValue(api.scanOffersEnabled);
  const autoUpdateChecked = useValue(api.autoUpdateEnabled);
  const autoSchemaChecked = useValue(api.autoSchemaEnabled);
  const schemaSampleSize = useValue(api.schemaSampleSize);
  const dateDisplayFormat = useValue(api.dateDisplayFormat);
  // Not rendered directly — it is the debloater's re-render trigger. See the
  // computed's note in the controller.
  const featureVisibility = useValue(api.featureVisibility);
  const interfaceEngine = useValue(api.interfaceEngine);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `featureVisibility` is subscribed as the debloater's re-render trigger (see its note above) — the memo has to recompute when it changes even though its body never names it.
  return useMemo(
    () => ({
      version: api.version,

      updatesFromStore,
      updateCheckStatus,
      foundVersion,
      updateButtonLabel,
      updateStatusLabel,
      updateButtonColor,
      onCheckForUpdates: api.onCheckForUpdates,
      onInstallUpdate: api.onInstallUpdate,

      secretsProtection,
      rememberPasswords,
      onRememberPasswordsChange: (choice: RememberPasswords) =>
        void api.onRememberPasswordsChange(choice),
      telemetryEnabled: telemetryChecked,
      onToggleTelemetry: api.onToggleTelemetry,
      tipsEnabled: tipsChecked,
      onToggleTips: api.onToggleTips,
      scanOffersEnabled: scanOffersChecked,
      onToggleScanOffers: api.onToggleScanOffers,
      autoUpdateEnabled: autoUpdateChecked,
      onToggleAutoUpdate: api.onToggleAutoUpdate,
      autoSchemaEnabled: autoSchemaChecked,
      onToggleAutoSchema: api.onToggleAutoSchema,
      schemaSampleSize,
      onSchemaSampleSizeChange: api.onSchemaSampleSizeChange,
      dateDisplayFormat,
      onDateDisplayFormatChange: api.onDateDisplayFormatChange,

      onOpenGitHub: api.onOpenGitHub,
      onOpenFeedback: api.onOpenFeedback,

      // Re-wrapped on every visibility change so the `memo()`-wrapped `InterfaceDebloater`
      // re-renders — the identity change a React context would supply through its own
      // `useCallback`.
      isFeatureVisible: (id: string) => api.isFeatureVisible(id),
      setFeatureVisible: (id: string, visible: boolean) => api.setFeatureVisible(id, visible),
      canHideFeature: (id: string) => api.canHideFeature(id),
      interfaceEngine,
      setInterfaceEngine: (engine: EngineFilter) => api.interfaceEngine.set(engine),

      activeTab,
      setActiveTab: (tab: AppMenuTab) => api.activeTab.set(tab)
    }),
    [
      api,
      updatesFromStore,
      updateCheckStatus,
      foundVersion,
      updateButtonLabel,
      updateStatusLabel,
      updateButtonColor,
      secretsProtection,
      rememberPasswords,
      telemetryChecked,
      tipsChecked,
      scanOffersChecked,
      autoUpdateChecked,
      autoSchemaChecked,
      schemaSampleSize,
      dateDisplayFormat,
      featureVisibility,
      interfaceEngine,
      activeTab
    ]
  );
}
