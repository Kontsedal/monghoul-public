/**
 * The SQL catalog rows' icons, one per kind, from the sidebar's
 * icon set. A group uses the folder treatment.
 */
import type { CatalogRowKind } from '@renderer/features/sidebar/rows/sidebar.rows';
import type { IconType } from 'react-icons';
import {
  MdAccountTree,
  MdCategory,
  MdCloudQueue,
  MdFlashOn,
  MdFolder,
  MdFormatListNumbered,
  MdFunctions,
  MdLayers,
  MdMenuBook,
  MdPlayCircleOutline,
  MdSearch,
  MdSort,
  MdStorage,
  MdTableChart,
  MdTerminal,
  MdViewQuilt,
  MdVisibility,
  MdVpnKey
} from 'react-icons/md';

const ICONS: Record<CatalogRowKind, IconType> = {
  database: MdStorage,
  schema: MdAccountTree,
  group: MdFolder,
  table: MdTableChart,
  'partitioned-table': MdViewQuilt,
  view: MdVisibility,
  'materialized-view': MdLayers,
  'foreign-table': MdCloudQueue,
  sequence: MdFormatListNumbered,
  function: MdFunctions,
  procedure: MdPlayCircleOutline,
  type: MdCategory,
  dictionary: MdMenuBook,
  index: MdSort,
  trigger: MdFlashOn,
  browse: MdSearch,
  console: MdTerminal,
  key: MdVpnKey
};

const FALLBACK = 'var(--color-foreground-tertiary)';

/** The icon of a catalog kind, for a list that draws its own (the palette's object rows). */
export function catalogIconOf(kind: string): IconType | undefined {
  return (ICONS as Record<string, IconType | undefined>)[kind];
}

export function renderCatalogIcon(kind: CatalogRowKind, color?: string): React.ReactNode {
  const Icon = ICONS[kind];
  // A group is a folder, in the folders' colour; every object takes its connection's.
  return <Icon size={16} color={kind === 'group' ? FALLBACK : (color ?? FALLBACK)} />;
}
