import type { LayoutNode, Panel, TabMeta } from '@shared/types';
import type { RefObject } from 'react';
import type { PanelImperativeHandle } from 'react-resizable-panels';

export type AppController = {
  // Loading
  isLoading: boolean;
  uiStateLoaded: boolean;

  // Sidebar
  isSidebarVisible: boolean;
  sidebarWidth: number;
  hasConnections: boolean;
  onSidebarLayoutChange: ((layout: Record<string, number>) => void) | undefined;
  sidebarPanelRef: RefObject<PanelImperativeHandle | null>;

  // Layout, from the owned structure shell
  layout: LayoutNode | null;
  panels: Record<string, Panel> | null;
  tabMeta: Record<string, TabMeta>;
  onLayoutSizesChange: (panelIds: string[], sizes: number[]) => void;
  activePanelId: string | undefined;

  // Command palette
  commandPaletteOpen: boolean;
  onCommandPaletteClose: () => void;

  // Update
  updateInfo: UpdateInfo | null;
  onInstallUpdate: () => void;

  // Platform
  needsTrafficLightInset: boolean;
};

type UpdateInfo = {
  version: string;
  manual: boolean;
  installing: boolean;
  error: string | null;
};
