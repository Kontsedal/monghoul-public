/**
 * The view contract, in its own file: an inferred controller type cannot survive an api that holds
 * signals.
 *
 * Which side supplies each field is the interesting part, and it is not visible from
 * the type — see the controller and the bridge. The refs, `menuPos` and the four hover
 * handlers are the bridge's; everything else is the controller's.
 */
export interface ThemeSelectorController {
  /* State */
  isOpen: boolean;
  menuPos: { bottom: number; right: number };
  isLoading: boolean;
  currentThemeId: string;
  currentThemeName: string;
  builtIn: Array<{ id: string; name: string; isBuiltIn: boolean }>;
  custom: Array<{ id: string; name: string; isBuiltIn: boolean }>;
  previewMap: Map<string, string[]>;

  /* Refs */
  buttonRef: React.RefObject<HTMLButtonElement | null>;
  menuRef: React.RefObject<HTMLDivElement | null>;

  /* Handlers */
  toggleMenu: () => void;
  handleThemeSelect: (themeId: string) => Promise<void>;
  handleOpenEditor: () => void;
  handleItemHoverEnter: (e: React.MouseEvent<HTMLButtonElement>, isActive: boolean) => void;
  handleItemHoverLeave: (e: React.MouseEvent<HTMLButtonElement>, isActive: boolean) => void;
  handleEditorHoverEnter: (e: React.MouseEvent<HTMLButtonElement>) => void;
  handleEditorHoverLeave: (e: React.MouseEvent<HTMLButtonElement>) => void;
  getPreviewColors: (themeId: string) => string[];
}
