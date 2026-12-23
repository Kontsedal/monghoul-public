export type AppInfoController = {
  version: string;
  /**
   * Opens the app menu drawer (About + Preferences + interface debloater), or closes it again
   * if this trigger is what opened it.
   */
  onToggle: () => void;
  /**
   * A click on the version: a lone one toggles the drawer, as the rest of the button does, and
   * seven quick ones copy the support block. See the composable for the counting rules.
   */
  onVersionClick: () => void;
};
