type SettingToggle = {
  checked: boolean;
  onToggle: () => void;
};

/**
 * First run asks for CONSENT and nothing else.
 *
 * Tips, automatic updates, schema analysis and its sample size live in Settings (`appMenuDrawer`):
 * a first-time user has no basis for deciding about tip overlays or sample sizes, and the one
 * choice that belongs on screen zero is the privacy one.
 */
export type NoConnectionsController = {
  telemetry: SettingToggle;
  onAddConnection: () => void;
  /** Opens the app-menu drawer, where the other four preferences live. */
  onOpenSettings: () => void;
};
