/**
 * The details of one ClickHouse object: the SQL details window
 * (`../catalogDetails.controller.ts`) with ClickHouse's describe,
 * its backtick-quoted name and its Browse. The describe reads `system.tables`, `system.columns`
 * and the sections the login may read; it runs no query on the object. Every kind can be browsed:
 * Browse opens `SELECT * FROM db.name LIMIT 100` as a draft.
 */
import {
  type ClickhouseObjectLocator,
  clickhouseDetailsQuery
} from '@renderer/data/queries/catalog/clickhouseCatalog';
import type { ClickhouseObjectDescription } from '@shared/providers/clickhouse/clickhouseCatalog';
import { qualifiedClickhouseName } from '@shared/providers/clickhouse/clickhouseQuote';
import {
  type CatalogDetailsProps,
  createCatalogDetailsController
} from '../catalogDetails.controller';

export type ClickhouseDetailsModalProps = CatalogDetailsProps<ClickhouseObjectLocator>;

const KIND_WORD: Record<ClickhouseObjectLocator['kind'], string> = {
  table: 'Table',
  view: 'View',
  'materialized-view': 'Materialized view',
  dictionary: 'Dictionary'
};

const AVAILABLE = { state: 'available' } as const;

export const clickhouseDetailsModalController = createCatalogDetailsController<
  ClickhouseObjectLocator,
  ClickhouseObjectDescription,
  typeof AVAILABLE
>({
  query: clickhouseDetailsQuery,
  nameOf: qualifiedClickhouseName,
  kindLabelOf: (locator) => KIND_WORD[locator.kind],
  browseOf: () => AVAILABLE,
  browseLocatorOf: (locator) => locator
});
