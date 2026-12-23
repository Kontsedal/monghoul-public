import { describe, expect, it } from 'bun:test';
import type { ClickhouseLocator } from '@shared/providers/clickhouse/clickhouseLocator';
import {
  clickhouseLocatorKey,
  clickhousePinId,
  clickhouseResourceRowId
} from '@shared/providers/clickhouse/clickhouseNavigation';
import { clickhouseLocatorKey as serverKey } from '@sidecar/providers/clickhouse/catalog/clickhouseLocator';
import { providerResourceId } from '@sidecar/providers/postgresql/contract/postgresqlLocator';
import { postgresqlPinId } from '@sidecar/providers/sql/catalog/sqlPinsRepository';

/**
 * The ClickHouse row IDs of the renderer agree with the sidecar's: a locator's key, a row's `pr:`
 * ID and a pin's `pp:` ID, so a saved row and a pin find their rows.
 */

const LOCATORS: ClickhouseLocator[] = [
  { version: 1, providerId: 'clickhouse', kind: 'database', database: 'events' },
  { version: 1, providerId: 'clickhouse', kind: 'table', database: 'odd.name é', name: 'a`b' },
  {
    version: 1,
    providerId: 'clickhouse',
    kind: 'dictionary',
    database: 'events',
    name: 'countries'
  }
];

describe('the ClickHouse row IDs', () => {
  it("the key and the row ID are the sidecar's", () => {
    for (const locator of LOCATORS) {
      expect(clickhouseLocatorKey(locator)).toBe(serverKey(locator));
      expect(clickhouseResourceRowId('ch1', locator)).toBe(
        providerResourceId('ch1', serverKey(locator))
      );
    }
  });

  it("the pin ID is the sidecar's", () => {
    for (const locator of LOCATORS) {
      expect(clickhousePinId('ch1', locator)).toBe(postgresqlPinId('ch1', serverKey(locator)));
    }
  });
});
