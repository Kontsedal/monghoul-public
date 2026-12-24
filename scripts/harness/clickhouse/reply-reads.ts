/**
 * The reply server's reads with one fixed answer: the version, the settings, the typed read and the
 * errors. It also holds the tables that the refused CREATE check asks about.
 */
import { DB, fail, jsonRows, meets, noReply, type Replies, VERSION } from './reply-format';

/** `valueTypes` is the recorded body of the typed read. */
export function createReadReplies(valueTypes: Uint8Array): Replies {
  const tables = new Set<string>();

  return ({ text, params, queryId, user, ok, rule }) => {
    const readSettings = !user.readonly;
    let m: RegExpExecArray | null;

    if (rule(/^SELECT 1 FORMAT TSVRaw$/, { database: DB, settings: {} })) return ok('1\n');
    if (user.readonly && /^SELECT 1$/.test(text) && params.get('database') === null) {
      // Only reached with a setting the user may send with its own value.
      return ok('1\n');
    }
    if (
      rule(
        /^SELECT version\(\), currentUser\(\), timezone\(\) FORMAT JSONCompactEachRowWithNamesAndTypes$/,
        { database: DB, settings: {} }
      )
    ) {
      return ok(
        jsonRows(
          ['version()', 'currentUser()', 'timezone()'],
          ['String', 'String', 'String'],
          [[VERSION, user.name, 'UTC']]
        )
      );
    }
    if (
      rule(/^SELECT \* FROM monghoul_ch_test\.no_such_table FORMAT TSVRaw$/, {
        database: DB,
        settings: {}
      })
    ) {
      return fail(
        404,
        60,
        'UNKNOWN_TABLE',
        `Unknown table expression identifier 'monghoul_ch_test.no_such_table' in scope SELECT * FROM monghoul_ch_test.no_such_table.`,
        queryId
      );
    }
    if (
      readSettings &&
      rule(
        /^SELECT getSetting\('readonly'\), getSetting\('max_execution_time'\), toDecimal32\('1\.10', 2\) FORMAT JSONCompactEachRowWithNamesAndTypes$/,
        { database: DB, settings: 'read' }
      )
    ) {
      return ok(
        jsonRows(
          ["getSetting('readonly')", "getSetting('max_execution_time')", "toDecimal32('1.10', 2)"],
          ['UInt8', 'UInt64', 'Decimal(9, 2)'],
          [[2, 30, '1.10']]
        )
      );
    }
    m = /^CREATE TABLE monghoul_ch_test\.(harness_refused_\d+) \(x UInt8\) ENGINE = Memory$/.exec(
      text
    );
    if (m) {
      if (params.get('readonly') === '2') {
        return fail(500, 164, 'READONLY', 'Cannot execute query in readonly mode.', queryId);
      }
      if (!meets(params, { settings: {} })) return noReply(text);
      tables.add(m[1] ?? '');
      return ok('');
    }
    m = rule(/^EXISTS TABLE monghoul_ch_test\.(harness_refused_\d+) FORMAT TSVRaw$/, {
      database: DB,
      settings: {}
    });
    if (m) {
      return ok(`${tables.has(m[1] ?? '') ? 1 : 0}\n`);
    }
    m = rule(/^DROP TABLE IF EXISTS monghoul_ch_test\.(harness_refused_\d+)$/, { settings: {} });
    if (m) {
      tables.delete(m[1] ?? '');
      return ok('');
    }
    if (
      user.readonly &&
      rule(
        /^SELECT getSetting\('readonly'\), toInt64\(9007199254740993\) FORMAT JSONCompactEachRowWithNamesAndTypes$/,
        { database: DB, settings: {} }
      )
    ) {
      return ok('["a", "b"]\n["UInt8", "Int64"]\n[1, 9007199254740993]\n');
    }
    if (
      readSettings &&
      rule(
        /^SELECT id, i64, i256, u256, f32, f64, d76, s, fs, at64, doc, m FROM value_types ORDER BY id FORMAT JSONCompactEachRowWithNamesAndTypes$/,
        { database: DB, settings: 'read' }
      )
    ) {
      return ok(valueTypes);
    }
    if (rule(/^SELECT 'ééé', \( FORMAT TSVRaw$/, { database: DB, settings: {} })) {
      return fail(
        400,
        62,
        'SYNTAX_ERROR',
        'Syntax error: failed at position 18 ((): (. Unmatched parentheses: (',
        queryId
      );
    }
    return null;
  };
}
