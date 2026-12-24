import type { PaletteCandidate } from '@renderer/features/commandPalette/commandPalette.types';
import { buildPreview } from '@renderer/features/commandPalette/preview/commandPalette.preview';
import {
  closedTabRow,
  commandRow,
  connectionRow,
  favoriteRow,
  mongoCollectionRow
} from '@tests/helpers/client/paletteRows';
import { describe, expect, it } from 'vitest';

/**
 * The palette's preview of a SQL draft and a PostgreSQL saved query: the SQL reads as SQL, a saved
 * query says it opens as a draft that does not run, and one this build cannot read says why.
 */

const preview = (result: PaletteCandidate) => buildPreview(result, [], {} as never, () => '');

describe('the palette preview of PostgreSQL entries', () => {
  it("draws a draft's text as SQL with the SQL query badge", () => {
    const shown = preview(closedTabRow({ tabType: 'provider-query', code: 'SELECT 1' }));
    expect(shown).toMatchObject({ badge: 'SQL query', code: { language: 'sql' } });
  });

  it('shows a PostgreSQL saved query as SQL that opens as a draft', () => {
    const shown = preview(
      favoriteRow({
        favorite: {
          type: 'query',
          code: 'SELECT 1',
          providerId: 'postgresql',
          request: {}
        } as never
      })
    );
    expect(shown).toMatchObject({
      badge: 'favorite · SQL query',
      code: { language: 'sql' },
      footnote: 'Enter opens it as a SQL draft. It does not run.'
    });
    const mongo = preview(
      favoriteRow({
        favorite: { type: 'query', code: 'db.a.find()', providerId: 'mongodb' } as never
      })
    );
    expect(mongo).toMatchObject({ badge: 'favorite · query', code: { language: 'javascript' } });
  });

  it('says why a saved query this build cannot read does not open', () => {
    const shown = preview(
      favoriteRow({
        unavailableReason: 'saved by a newer version',
        favorite: { type: 'query', providerId: 'postgresql', description: 'mine' } as never
      })
    );
    expect(shown).toMatchObject({
      description: 'saved by a newer version',
      footnote: 'This version cannot open it.',
      // A PostgreSQL saved query with no readable request is still a SQL one (by its type).
      badge: 'favorite · SQL query'
    });
  });
});

describe('the palette preview of a command (RLQ word fixes)', () => {
  it('says what Enter does, and names no shortcut a command does not have', () => {
    const bound = preview(commandRow({ label: 'Close tab', keys: ['Ctrl+W'] }));
    expect(bound?.footnote).toBe('Enter runs it, exactly as its shortcut would.');
    const unbound = preview(commandRow({ label: 'Review changes', keys: [] }));
    expect(unbound?.footnote).toBe('Enter runs it.');
  });

  it('draws a log command`s scope as prose, and says Enter opens the Logs window', () => {
    const shown = preview(
      commandRow({
        commandId: 'logs.attemptsForConnection',
        label: 'Connection attempts for current connection',
        keys: [],
        scope: 'Connection attempts for Orders (PostgreSQL)'
      })
    );
    expect(shown?.sections).toEqual([
      { label: 'Opens', lines: ['Connection attempts for Orders (PostgreSQL)'], prose: true }
    ]);
    expect(shown?.footnote).toBe('Enter opens the Operation Logs window.');
  });
});

describe('the palette preview of a SQL or Redis connection', () => {
  const catalog = {
    resources: [],
    providerDatabases: [
      { connectionId: 'pg1', name: 'shop' },
      { connectionId: 'pg1', name: 'crm' },
      { connectionId: 'rd1', name: '10' },
      { connectionId: 'rd1', name: '2' },
      { connectionId: 'other', name: 'x' }
    ]
  };
  const connection = (connectionId: string, providerId: PaletteCandidate['providerId']) =>
    buildPreview(
      connectionRow({
        id: `connection:${connectionId}`,
        connectionId,
        connectionName: 'Orders',
        label: 'Orders',
        ...(providerId ? { providerId } : {})
      }),
      [],
      catalog,
      () => ''
    );

  it("counts the profile's own cached databases, not MongoDB's, and names the engine", () => {
    expect(connection('pg1', 'postgresql')).toMatchObject({
      subtitle: 'PostgreSQL',
      stats: [{ label: 'Databases', value: '2' }],
      sections: [{ label: 'Databases', lines: ['shop', 'crm'] }]
    });
    expect(connection('rd1', 'redis')).toMatchObject({
      subtitle: 'Redis',
      stats: [{ label: 'Databases', value: '2' }],
      sections: [{ label: 'Databases', lines: ['db2', 'db10'] }]
    });
  });

  it('says that none is cached, and a SQLite file shows no database count', () => {
    const none = connection('ch1', 'clickhouse');
    expect(none?.stats).toBeUndefined();
    expect(none?.description).toBe(
      'No databases are cached for this connection yet. Open it in the sidebar to list them.'
    );
    const file = connection('sq1', 'sqlite');
    expect(file).toMatchObject({ subtitle: 'SQLite' });
    expect(file?.stats).toBeUndefined();
    expect(file?.description).toBeUndefined();
  });
});

describe('the palette preview of a MongoDB collection', () => {
  it('names the kind, and says when the collection is pinned', () => {
    expect(preview(mongoCollectionRow({ isPinned: true }))?.badge).toBe('collection · pinned');
    expect(preview(mongoCollectionRow({ isPinned: false }))?.badge).toBe('collection');
  });
});
