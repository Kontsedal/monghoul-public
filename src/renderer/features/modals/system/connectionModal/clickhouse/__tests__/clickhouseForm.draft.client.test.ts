import {
  CLICKHOUSE_FORM,
  clickhouseUrlSummary,
  defaultClickhouseTlsMode,
  parseClickhouseFormUrl
} from '@renderer/features/modals/system/connectionModal/clickhouse/clickhouseForm.engine';
import {
  applyUrlFields,
  editDraft,
  generateSqlName,
  profileInputOf,
  type SqlDraft,
  seedDraft,
  stagesAlways,
  validateDraft
} from '@renderer/features/modals/system/connectionModal/sql/sqlForm.draft';
import type { ClickhouseProfileView } from '@shared/providers/clickhouse/clickhouseProfile';
import { describe, expect, it } from 'vitest';

/**
 * ClickHouse's form rules through the SQL form's rules: the defaults, the port that follows TLS
 * until typed, the URL that keeps the form's TLS, the CA rule, the generated name and the
 * profile input.
 */

const E = CLICKHOUSE_FORM;
const NONE = new Set<'password' | 'sshPassword'>();

const fresh = (patch: Partial<SqlDraft> = {}): SqlDraft => ({
  ...seedDraft(E, undefined),
  ...patch
});

const VIEW: ClickhouseProfileView = {
  id: 'ch-1',
  providerId: 'clickhouse',
  availability: 'available',
  configRevision: 3,
  name: 'Events',
  color: null,
  config: {
    version: 1,
    host: 'ch.example',
    port: 9443,
    database: 'events',
    username: 'reader',
    tls: { mode: 'verify-ca', caPath: '/ca.crt' },
    connectTimeoutMs: 10_000,
    queryTimeoutMs: 30_000,
    resultCap: 1000,
    accessMode: 'read-only'
  },
  settings: { storeResultDocs: 'on', writeProtection: false },
  secrets: { password: 'stored', sshPassword: 'none' },
  passwordSaved: true,
  hasPassword: true,
  credentialsRequired: false
};

describe("ClickHouse's Stage edits", () => {
  it('stays on: the draft seeds on, and the config never holds the key, also from an off draft', () => {
    expect(fresh().stageEdits).toBe(true);
    expect(seedDraft(E, VIEW).stageEdits).toBe(true);
    expect(stagesAlways(E)).toBe(true);
    const input = profileInputOf(E, fresh({ stageEdits: false }), NONE, 'x');
    expect(input.config).not.toHaveProperty('stageEdits');
  });
});

describe("ClickHouse's form rules", () => {
  it('a new form starts at localhost with TLS off, port 8123, the default database and user', () => {
    expect(fresh()).toMatchObject({
      host: 'localhost',
      port: '8123',
      portChosen: false,
      database: 'default',
      username: 'default',
      tlsMode: 'disable',
      tlsModeChosen: false,
      connectTimeoutSeconds: '10',
      queryTimeoutSeconds: '30'
    });
    expect(defaultClickhouseTlsMode('ch.example')).toBe('verify-system');
    expect(defaultClickhouseTlsMode('127.0.0.1')).toBe('disable');
  });

  it('the port follows TLS until the user types one', () => {
    const remote = editDraft(E, fresh(), { host: 'ch.example' });
    expect(remote).toMatchObject({ tlsMode: 'verify-system', port: '8443' });
    const plain = editDraft(E, remote, { tlsMode: 'disable' });
    expect(plain.port).toBe('8123');
    const typed = editDraft(E, plain, { port: '9000' });
    expect(typed.portChosen).toBe(true);
    expect(editDraft(E, typed, { tlsMode: 'verify-system' }).port).toBe('9000');
  });

  it('an edited profile keeps a port of its own and follows TLS from a default one', () => {
    expect(seedDraft(E, VIEW)).toMatchObject({
      port: '9443',
      portChosen: true,
      tlsModeChosen: true
    });
    const onDefault = seedDraft(E, { ...VIEW, config: { ...VIEW.config, port: 8443 } });
    expect(onDefault.portChosen).toBe(false);
    expect(editDraft(E, onDefault, { tlsMode: 'disable' }).port).toBe('8123');
  });

  it('a pasted URL fills the fields; with no secure it keeps the form TLS mode', () => {
    const parsed = parseClickhouseFormUrl('https://ann:pw@ch.example/events');
    if (!parsed.ok) throw new Error(parsed.error);
    const applied = applyUrlFields(E, fresh(), parsed.fields);
    expect(applied).toMatchObject({
      host: 'ch.example',
      port: '8443',
      portChosen: false,
      database: 'events',
      username: 'ann',
      password: 'pw',
      passwordSet: true,
      tlsMode: 'verify-system'
    });
    const kept = parseClickhouseFormUrl('clickhouse://ch.example:9000');
    if (!kept.ok) throw new Error(kept.error);
    const chosen = editDraft(E, fresh(), { tlsMode: 'verify-ca', caPath: '/ca.crt' });
    expect(applyUrlFields(E, chosen, kept.fields)).toMatchObject({
      tlsMode: 'verify-ca',
      port: '9000',
      portChosen: true
    });
    expect(clickhouseUrlSummary(parsed.fields)).toBe('https://ann@ch.example/events');
    const refused = parseClickhouseFormUrl('ftp://ch.example');
    expect(refused.ok).toBe(false);
  });

  it('a CA file needs Verify with a CA file, and that mode needs a file', () => {
    expect(validateDraft(E, fresh({ tlsMode: 'verify-system', caPath: '/ca.crt' })).caPath).toBe(
      'A CA file needs the Verify with a CA file mode. Choose it, or remove the CA file.'
    );
    expect(validateDraft(E, fresh({ tlsMode: 'verify-ca' })).caPath).toBe(
      'Choose the CA file this mode checks the server against.'
    );
    expect(
      validateDraft(E, fresh({ tlsMode: 'verify-ca', caPath: '/ca.crt' })).caPath
    ).toBeUndefined();
    expect(validateDraft(E, fresh({ port: '0' })).port).toBe(
      'Port must be a whole number from 1 to 65535.'
    );
  });

  it('builds a ClickHouse profile input with the CA only for its mode', () => {
    const input = profileInputOf(
      E,
      fresh({ host: 'ch.example', tlsMode: 'verify-ca', caPath: ' /ca.crt ', port: '8443' }),
      NONE,
      'Events'
    );
    expect(input).toMatchObject({
      providerId: 'clickhouse',
      name: 'Events',
      config: {
        host: 'ch.example',
        port: 8443,
        database: 'default',
        username: 'default',
        tls: { mode: 'verify-ca', caPath: '/ca.crt' }
      }
    });
    const plain = profileInputOf(E, fresh({ caPath: '' }), NONE, 'x');
    expect(plain.config.tls).toEqual({ mode: 'disable' });
  });

  it('names a profile by its host, a port off the TLS default and a database other than default', () => {
    const none = new Set<string>();
    expect(generateSqlName(E, fresh(), none)).toBe('localhost');
    expect(generateSqlName(E, fresh({ port: '9000' }), none)).toBe('localhost:9000');
    expect(
      generateSqlName(
        E,
        fresh({ tlsMode: 'verify-system', port: '8443', database: 'events' }),
        none
      )
    ).toBe('localhost/events');
    expect(generateSqlName(E, fresh(), new Set(['localhost']))).toBe('localhost (2)');
  });
});
