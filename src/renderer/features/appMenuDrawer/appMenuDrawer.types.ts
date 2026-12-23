/**
 * The view's contract, written out rather than inferred: an inferred controller type cannot
 * survive an api that holds signals.
 */

import type { EngineFilter } from '@renderer/featureVisibility/featureRegistry';
import type { RememberPasswords } from '@renderer/platform/secretsFallback/passwordStorage';
import type { DateDisplayFormat } from '@renderer/utils/dateDisplayText';

export type UpdateCheckStatus =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  /** The update is downloading and installing. Nothing can be pressed until it ends. */
  | 'installing'
  /** The install of the waiting update failed. The button tries it again. */
  | 'install-failed'
  | 'error'
  /** A package manager owns this install, so the app does not check. Flatpak today. */
  | 'managed';

export type AppMenuTab = 'general' | 'interface';

/**
 * What protects the credentials stored on this device.
 *
 * One answer for each state, because the states want different things from the user. `unreadable` and
 * `foreign` both mean a stored secret cannot be read, and only one of them can save a new
 * credential; and a database can be in the healthy state and still hold rows written elsewhere,
 * which the state on its own reports as fine.
 *
 * - `keychain` — the key lives in the OS keychain and everything here opens with it.
 * - `device` — no keychain is available, so the key is derived from a value in the database
 *   itself. It is weaker.
 * - `unswept` — the keychain key is here, and an upgrade step that failed left some values under
 *   the older key or in a connection string.
 * - `partial` — the key is right, and some stored values were written under a different one.
 *   They are left alone; the rest of the app is normal.
 * - `unreadable` — no key reached this launch at all. Stored secrets cannot be read AND no new
 *   one can be saved, so this is the state that needs the keychain back.
 * - `foreign` — a working key is here and it is not the one the stored rows used. New credentials
 *   save normally; the old ones wait for a re-key.
 * - `unknown` — the status has not arrived yet.
 */
export type SecretsProtection =
  'keychain' | 'device' | 'unswept' | 'partial' | 'unreadable' | 'foreign' | 'unknown';

export interface AppMenuDrawerController {
  version: string;

  // Update
  /** A store delivers updates: no update row, no auto-update switch. */
  updatesFromStore: boolean;
  updateCheckStatus: UpdateCheckStatus;
  foundVersion: string | null;
  updateButtonLabel: string;
  updateStatusLabel: string;
  updateButtonColor: string | undefined;
  onCheckForUpdates: () => void;
  onInstallUpdate: () => void;

  // Security
  secretsProtection: SecretsProtection;
  /** On a device with no credential store: where a typed database password goes. Null with a key. */
  rememberPasswords: RememberPasswords | null;
  onRememberPasswordsChange: (choice: RememberPasswords) => void;

  // Preferences
  telemetryEnabled: boolean;
  onToggleTelemetry: () => void;
  tipsEnabled: boolean;
  onToggleTips: () => void;
  /** Offer to scan a MongoDB database for its map when it opens. */
  scanOffersEnabled: boolean;
  onToggleScanOffers: () => void;
  autoUpdateEnabled: boolean;
  onToggleAutoUpdate: () => void;
  autoSchemaEnabled: boolean;
  onToggleAutoSchema: () => void;
  schemaSampleSize: number;
  onSchemaSampleSizeChange: (size: number) => void;
  dateDisplayFormat: DateDisplayFormat;
  onDateDisplayFormatChange: (format: DateDisplayFormat) => void;

  // External links
  onOpenGitHub: () => void;
  onOpenFeedback: () => void;

  // Interface debloater
  isFeatureVisible: (id: string) => boolean;
  setFeatureVisible: (id: string, visible: boolean) => void;
  /** False => the feature's toggle is locked on (an engine's last view that is not Chart). */
  canHideFeature: (id: string) => boolean;
  /** The engine whose rows the Interface page shows, or all of them. */
  interfaceEngine: EngineFilter;
  setInterfaceEngine: (engine: EngineFilter) => void;

  // Tabs
  activeTab: AppMenuTab;
  setActiveTab: (tab: AppMenuTab) => void;
}
