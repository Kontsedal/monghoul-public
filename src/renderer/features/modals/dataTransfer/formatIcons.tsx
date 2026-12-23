import type { IconType } from 'react-icons';
import {
  MdDataObject,
  MdFolder,
  MdGridOn,
  MdStorage,
  MdTableChart,
  MdTextSnippet
} from 'react-icons/md';

/**
 * The icon for each transfer format and destination kind, shared by five modals. Icons, not emoji
 * in labels: an emoji ignores the theme (`.wiki/guides/ui-guide.md`) and lands in the accessible
 * name and `Select`'s search. CSV is `MdTextSnippet` so it does not look like Excel's grid;
 * `collection` and `database` match the command palette's `ICON_MAP`.
 */
export const FORMAT_ICONS = {
  json: MdDataObject,
  csv: MdTextSnippet,
  excel: MdGridOn,
  collection: MdTableChart,
  database: MdStorage,
  files: MdFolder
} as const satisfies Record<string, IconType>;
