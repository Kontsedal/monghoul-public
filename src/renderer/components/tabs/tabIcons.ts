import type { TabType } from '@shared/types';
import type { IconType } from 'react-icons';
import {
  MdCode,
  MdDataObject,
  MdDescription,
  MdLan,
  MdMonitorHeart,
  MdPeople,
  MdTab
} from 'react-icons/md';
import { TbKey, TbSql } from 'react-icons/tb';

/**
 * What kind of tab this is, as one glyph, for the tab strip and the command palette. One table
 * beside `TabContent`'s switch, so a tab type never looks like two things. `Record<TabType,
 * IconType>` makes a new tab type fail to compile until it has a glyph; `tabIcons.client.test.ts` checks
 * that every reader uses this table. `user-management` is `MdPeople` because it keeps more ink at
 * 12px (40.4px² against `MdManageAccounts`'s 25.1px²).
 */
export const TAB_ICON: Record<TabType, IconType> = {
  query: MdCode,
  markdown: MdDescription,
  'json-viewer': MdDataObject,
  'cluster-monitor': MdMonitorHeart,
  'user-management': MdPeople,
  // Boxes joined by lines, the map's own picture: collections and the references between them.
  // `MdHub` is the cluster monitor's replication, `MdSchema` is schema analysis's in the footer
  // and `MdAccountTree` is the aggregation builder's button, so this is the one left unclaimed.
  // The footer's scan row wears the same glyph, so a scan and its tab read as one thing.
  'database-map': MdLan,
  // A SQL draft. `MdCode` is MongoDB's query tab, so the two kinds do not look the same. A shell
  // prompt would say "command line"; Material has no SQL glyph, and its database glyphs mark
  // database rows, so the letters SQL say what the tab holds.
  'provider-query': TbSql,
  // A Redis tab: a key-value store's keys. Tabler's key, because `MdKey` marks a
  // password in this app's menus.
  redis: TbKey
};

/**
 * `Object.hasOwn` rather than `in`, because `in` walks the prototype chain. With `in`, a stored
 * tab type of `toString` or `valueOf` answers TRUE and hands the caller `Object.prototype`'s
 * member, which React then renders as a component. `tabIcons.client.test.ts` pins it.
 */
const isTabType = (value: string): value is TabType => Object.hasOwn(TAB_ICON, value);

/**
 * The glyph for a tab type this build may not know, with `MdTab` as the fallback. A type arrives as
 * a loose string from a search result (a closed tab read from storage) and from a workspace a newer
 * build wrote, and indexing the table would hand JSX an `undefined` component and break the whole
 * strip.
 */
export const tabIconFor = (type: string | undefined): IconType =>
  type !== undefined && isTabType(type) ? TAB_ICON[type] : MdTab;
