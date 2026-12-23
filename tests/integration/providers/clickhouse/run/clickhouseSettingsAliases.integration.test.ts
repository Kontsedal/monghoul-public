import { describe, expect, it } from 'bun:test';
import { deniedReadSetting } from '@shared/providers/clickhouse/clickhouseSettingsPolicy';
import {
  CH_FIXTURE_USERS,
  CH_SERVER_NAMES,
  CH_SERVERS,
  chFixtureHost,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';

/**
 * A read's own SETTINGS: the server knows some settings by a second name
 * (`system.settings.alias_for`). Each alias of a name the app keeps must be refused too, or a read
 * could set the name by its alias. A new server version with a new alias fails here.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';

describe.skipIf(!up)('the aliases of the settings a read may not set', () => {
  for (const server of CH_SERVER_NAMES) {
    it(`each alias of a denied name is denied on ${server}`, async () => {
      const admin = CH_FIXTURE_USERS.admin;
      const response = await fetch(`http://${host}:${CH_SERVERS[server].port}/`, {
        method: 'POST',
        headers: { 'X-ClickHouse-User': admin.user, 'X-ClickHouse-Key': admin.password },
        body: "SELECT name, alias_for FROM system.settings WHERE alias_for != '' FORMAT JSONEachRow"
      });
      const text = await response.text();
      expect(response.ok, text).toBe(true);
      const aliases = text
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { name: string; alias_for: string });
      const open = aliases.filter(
        (alias) =>
          deniedReadSetting(alias.alias_for) !== null && deniedReadSetting(alias.name) === null
      );
      expect(open).toEqual([]);
    });
  }
});
