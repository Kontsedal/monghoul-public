import {
  applyUrlFields,
  configOf,
  displayOnly,
  editDraft,
  engineFieldsChanged,
  fingerprintOf,
  generatePostgresqlName,
  type PostgresqlDraft,
  profileInputOf,
  secretsOf,
  seedDraft,
  tabOfErrors,
  validateDraft
} from '@renderer/features/modals/system/connectionModal/postgresql/postgresqlForm.draft';
import type { PostgresqlProfileView } from '@shared/providers/postgresql/postgresqlProfile';
import { describe, expect, it } from 'vitest';

/** The PostgreSQL form's pure rules. */

const NONE = new Set<'password' | 'sshPassword'>();

function draft(patch: Partial<PostgresqlDraft> = {}): PostgresqlDraft {
  return { ...seedDraft(undefined), username: 'ann', ...patch };
}

const VIEW: PostgresqlProfileView = {
  id: 'pg-1',
  providerId: 'postgresql',
  availability: 'available',
  configRevision: 4,
  name: 'Analytics',
  color: '#336699',
  config: {
    version: 1,
    host: 'db.example.com',
    port: 6543,
    database: 'sales',
    username: 'Ann',
    tls: { mode: 'verify-full', caPath: '/ca.crt' },
    ssh: {
      host: 'jump',
      port: 2222,
      username: 'u',
      authMethod: 'privateKey',
      privateKeyPath: '/k'
    },
    connectTimeoutMs: 15_000,
    queryTimeoutMs: 45_000,
    resultCap: 500,
    accessMode: 'read-only'
  },
  settings: { storeResultDocs: 'off', writeProtection: true },
  secrets: { password: 'stored', sshPassword: 'none' },
  passwordSaved: true,
  hasPassword: true,
  credentialsRequired: false
};

describe('seedDraft', () => {
  it('a new form takes the limits module defaults and the loopback TLS default', () => {
    expect(seedDraft(undefined)).toMatchObject({
      host: 'localhost',
      port: '5432',
      database: 'postgres',
      tlsMode: 'disable',
      tlsModeChosen: false,
      connectTimeoutSeconds: '10',
      queryTimeoutSeconds: '30',
      resultCap: '1000',
      accessMode: 'read-write',
      savePassword: true,
      storeResultDocs: 'on',
      writeProtection: false
    });
  });

  it('a switch keeps the carried name and color only', () => {
    expect(seedDraft(undefined, { name: 'Mine', color: '#ff0000' })).toEqual({
      ...seedDraft(undefined),
      name: 'Mine',
      color: '#ff0000'
    });
  });

  it('an edited profile seeds every field, and no secret value', () => {
    const seeded = seedDraft(VIEW);
    expect(seeded).toMatchObject({
      name: 'Analytics',
      host: 'db.example.com',
      port: '6543',
      username: 'Ann',
      tlsMode: 'verify-full',
      tlsModeChosen: true,
      caPath: '/ca.crt',
      sshEnabled: true,
      sshPort: '2222',
      sshAuthMethod: 'privateKey',
      connectTimeoutSeconds: '15',
      queryTimeoutSeconds: '45',
      resultCap: '500',
      accessMode: 'read-only',
      storeResultDocs: 'off',
      writeProtection: true,
      password: '',
      sshPassword: ''
    });
    // The seed goes back to the same configuration.
    expect(configOf(seeded)).toEqual(VIEW.config);
  });
});

describe('editDraft', () => {
  it('the TLS mode follows the host until the user chooses one', () => {
    const remote = editDraft(draft(), { host: 'db.example.com' });
    expect(remote.tlsMode).toBe('verify-full');
    expect(editDraft(remote, { host: '127.0.0.1' }).tlsMode).toBe('disable');
    const chosen = editDraft(remote, { tlsMode: 'require' });
    expect(editDraft(chosen, { host: 'localhost' }).tlsMode).toBe('require');
  });

  it('a typed password ends a pasted empty one', () => {
    const pasted = { ...draft(), passwordSet: true };
    expect(editDraft(pasted, { password: 'x' }).passwordSet).toBe(false);
  });
});

describe('applyUrlFields', () => {
  it('replaces the named fields and keeps the others', () => {
    const before = draft({ resultCap: '77', name: 'Kept' });
    const after = applyUrlFields(before, {
      host: 'db.example.com',
      port: 6000,
      username: 'bob',
      password: '',
      connectTimeoutMs: 20_000
    });
    expect(after).toMatchObject({
      name: 'Kept',
      resultCap: '77',
      host: 'db.example.com',
      port: '6000',
      database: 'postgres',
      username: 'bob',
      password: '',
      passwordSet: true,
      connectTimeoutSeconds: '20',
      tlsMode: 'verify-full'
    });
  });

  it('takes the URL TLS mode and CA, and then the mode stays', () => {
    const after = applyUrlFields(draft(), { host: 'h', tlsMode: 'verify-full', caPath: '/ca' });
    expect(after).toMatchObject({ tlsMode: 'verify-full', tlsModeChosen: true, caPath: '/ca' });
  });

  it('a URL with no sslmode takes its host default, also over a mode the user chose', () => {
    const chosen = editDraft(draft(), { tlsMode: 'disable' });
    const remote = applyUrlFields(chosen, { host: 'db.prod.example.com' });
    expect(remote.tlsMode).toBe('verify-full');
    expect(remote.tlsModeChosen).toBe(false);
    expect(applyUrlFields(chosen, { host: 'localhost' }).tlsMode).toBe('disable');
    // The URL's own mode wins and counts as chosen.
    const named = applyUrlFields(chosen, { host: 'db.prod.example.com', tlsMode: 'require' });
    expect(named).toMatchObject({ tlsMode: 'require', tlsModeChosen: true });
  });
});

describe('validateDraft', () => {
  it('a new draft with a username is valid', () => {
    expect(validateDraft(draft())).toEqual({});
  });

  it('refuses a NUL in the CA file path', () => {
    expect(validateDraft({ ...draft(), tlsMode: 'verify-full', caPath: '/ca\u0000.crt' })).toEqual({
      caPath: 'The CA file path must not contain a NUL character.'
    });
  });

  it('names each missing or invalid field', () => {
    const errors = validateDraft(
      draft({
        host: '  ',
        port: '70000',
        database: '',
        username: 'a\u0000b',
        connectTimeoutSeconds: '0',
        queryTimeoutSeconds: '601',
        resultCap: '1.5'
      })
    );
    expect(errors).toEqual({
      host: 'Host is required.',
      port: 'Port must be a whole number from 1 to 65535.',
      database: 'Database is required.',
      username: 'Username must not contain a NUL character.',
      connectTimeoutSeconds: 'Connect timeout must be a number of seconds from 1 to 120.',
      queryTimeoutSeconds: 'Query timeout must be a number of seconds from 1 to 600.',
      resultCap: 'Result cap must be a whole number from 1 to 10000.'
    });
  });

  it('accepts the range ends', () => {
    expect(
      validateDraft(
        draft({
          port: '65535',
          connectTimeoutSeconds: '120',
          queryTimeoutSeconds: '1',
          resultCap: '10000'
        })
      )
    ).toEqual({});
  });

  it('a timeout that is not whole seconds keeps its milliseconds on the next save', () => {
    const seeded = seedDraft({
      ...VIEW,
      config: { ...VIEW.config, connectTimeoutMs: 1500, queryTimeoutMs: 2250 }
    });
    expect(seeded.connectTimeoutSeconds).toBe('1.5');
    expect(validateDraft(seeded)).toEqual({});
    expect(configOf(seeded)).toMatchObject({ connectTimeoutMs: 1500, queryTimeoutMs: 2250 });
    // Below the minimum, or finer than a millisecond, is refused.
    expect(validateDraft(draft({ connectTimeoutSeconds: '0.5' })).connectTimeoutSeconds).toBe(
      'Connect timeout must be a number of seconds from 1 to 120.'
    );
    expect(validateDraft(draft({ connectTimeoutSeconds: '1.0001' })).connectTimeoutSeconds).toBe(
      'Connect timeout must be a number of seconds from 1 to 120.'
    );
  });

  it('refuses a NUL in the name, which no tab holds', () => {
    const errors = validateDraft(draft({ name: 'a\u0000b' }));
    expect(errors).toEqual({ name: 'Connection name must not contain a NUL character.' });
    expect(tabOfErrors(errors)).toBeUndefined();
  });

  it('refuses a CA file without verify-full, and keeps the path', () => {
    expect(validateDraft(draft({ tlsMode: 'require', caPath: '/ca' })).caPath).toBe(
      'A CA file needs the Verify full mode. Choose it, or remove the CA file.'
    );
    expect(validateDraft(draft({ tlsMode: 'verify-full', caPath: '/ca' }))).toEqual({});
  });

  it('checks the SSH fields only while SSH is on', () => {
    const off = draft({ sshHost: '', sshUsername: '' });
    expect(validateDraft(off)).toEqual({});
    const on = { ...off, sshEnabled: true, sshPort: '0', sshAuthMethod: 'privateKey' as const };
    expect(validateDraft(on)).toEqual({
      sshHost: 'SSH host is required.',
      sshPort: 'SSH port must be a whole number from 1 to 65535.',
      sshUsername: 'SSH username is required.',
      sshPrivateKeyPath: 'Private key file is required.'
    });
  });

  it('the first tab with an error is the one to show', () => {
    expect(tabOfErrors({ resultCap: 'x', sshHost: 'y' })).toBe('security');
    expect(tabOfErrors({ resultCap: 'x' })).toBe('advanced');
    expect(tabOfErrors({ port: 'x', resultCap: 'y' })).toBe('general');
    expect(tabOfErrors({})).toBeUndefined();
  });
});

describe('configOf and the input', () => {
  it('run on open is on by default and is stored only when off', () => {
    expect(draft().autoRunOnOpen).toBe(true);
    expect(configOf(draft())).not.toHaveProperty('autoRunOnOpen');
    expect(configOf(draft({ autoRunOnOpen: false }))).toMatchObject({ autoRunOnOpen: false });
    const off = seedDraft({ ...VIEW, config: { ...VIEW.config, autoRunOnOpen: false } });
    expect(off.autoRunOnOpen).toBe(false);
    expect(seedDraft(VIEW).autoRunOnOpen).toBe(true);
  });

  it('Stage edits is on by default, is stored only when off, and round-trips', () => {
    expect(draft().stageEdits).toBe(true);
    expect(configOf(draft())).not.toHaveProperty('stageEdits');
    expect(configOf(draft({ stageEdits: false }))).toMatchObject({ stageEdits: false });
    const off = seedDraft({ ...VIEW, config: { ...VIEW.config, stageEdits: false } });
    expect(off.stageEdits).toBe(false);
    expect(configOf(off)).toMatchObject({ stageEdits: false });
    expect(seedDraft({ ...VIEW, config: { ...VIEW.config, stageEdits: true } }).stageEdits).toBe(
      true
    );
  });

  it('a stored enumValuesInStrings loads and the next save drops it', () => {
    const old = seedDraft({ ...VIEW, config: { ...VIEW.config, enumValuesInStrings: false } });
    expect(old).not.toHaveProperty('enumValuesInStrings');
    expect(configOf(old)).not.toHaveProperty('enumValuesInStrings');
  });

  it('trims the hosts only, and converts seconds once', () => {
    const config = configOf(
      draft({ host: ' db ', database: ' Sales ', username: ' Ann ', queryTimeoutSeconds: '45' })
    );
    expect(config).toMatchObject({
      host: 'db',
      database: ' Sales ',
      username: ' Ann ',
      queryTimeoutMs: 45_000,
      connectTimeoutMs: 10_000
    });
  });

  it('sends a CA path only with verify-full, and no SSH while SSH is off', () => {
    expect(configOf(draft({ tlsMode: 'verify-full', caPath: ' /ca ' })).tls).toEqual({
      mode: 'verify-full',
      caPath: '/ca'
    });
    expect(configOf(draft({ tlsMode: 'verify-full', caPath: '' })).tls).toEqual({
      mode: 'verify-full'
    });
    expect('ssh' in configOf(draft({ sshHost: 'jump' }))).toBe(false);
  });

  it('sends a private key path only with the private key method', () => {
    const base = draft({
      sshEnabled: true,
      sshHost: 'j',
      sshUsername: 'u',
      sshPrivateKeyPath: '/k'
    });
    expect(configOf(base).ssh).toEqual({
      host: 'j',
      port: 22,
      username: 'u',
      authMethod: 'password'
    });
    expect(configOf({ ...base, sshAuthMethod: 'privateKey' }).ssh?.privateKeyPath).toBe('/k');
  });

  it('builds the profile input with the settings', () => {
    const input = profileInputOf(draft({ color: '', writeProtection: true }), NONE, 'Name');
    expect(input).toMatchObject({
      providerId: 'postgresql',
      name: 'Name',
      color: null,
      storeResultDocs: 'on',
      writeProtection: { enabled: true },
      savePassword: true
    });
  });
});

describe('secretsOf', () => {
  it('an empty box keeps, a typed value sets with Save password, Clear clears', () => {
    expect(secretsOf(draft(), NONE).password).toEqual({ action: 'keep' });
    expect(secretsOf(draft({ password: 'p', savePassword: false }), NONE).password).toEqual({
      action: 'set',
      value: 'p',
      persist: false
    });
    expect(secretsOf(draft({ password: 'p' }), new Set(['password'])).password).toEqual({
      action: 'clear'
    });
  });

  it('a pasted empty password is set, not kept', () => {
    expect(secretsOf(draft({ passwordSet: true }), NONE).password).toEqual({
      action: 'set',
      value: '',
      persist: true
    });
  });

  it('the SSH password always persists, and only the password method sends one', () => {
    const ssh = draft({ sshEnabled: true, sshPassword: 's', savePassword: false });
    expect(secretsOf(ssh, NONE).sshPassword).toEqual({ action: 'set', value: 's', persist: true });
    expect(secretsOf({ ...ssh, sshAuthMethod: 'privateKey' }, NONE).sshPassword).toEqual({
      action: 'keep'
    });
    expect(secretsOf({ ...ssh, sshEnabled: false }, NONE).sshPassword).toEqual({ action: 'keep' });
  });
});

describe('fingerprintOf', () => {
  const base = draft();
  const same = (patch: Partial<PostgresqlDraft>) =>
    fingerprintOf({ ...base, ...patch }, NONE) === fingerprintOf(base, NONE);

  it('changes with each field a Test reads', () => {
    const tested: Partial<PostgresqlDraft>[] = [
      { host: 'other' },
      { port: '5433' },
      { database: 'x' },
      { username: 'bob' },
      { password: 'p' },
      { passwordSet: true },
      { tlsMode: 'require' },
      { caPath: '/ca' },
      { sshEnabled: true },
      { sshHost: 'j' },
      { sshPort: '23' },
      { sshUsername: 'u' },
      { sshAuthMethod: 'privateKey' },
      { sshPassword: 's' },
      { sshPrivateKeyPath: '/k' },
      { connectTimeoutSeconds: '11' }
    ];
    for (const patch of tested)
      expect({ patch, same: same(patch) }).toEqual({ patch, same: false });
    expect(fingerprintOf(base, new Set(['password']))).not.toBe(fingerprintOf(base, NONE));
  });

  it('stays with the fields a Test does not read', () => {
    const untested: Partial<PostgresqlDraft>[] = [
      { name: 'n' },
      { color: '#fff' },
      { queryTimeoutSeconds: '99' },
      { resultCap: '5' },
      { accessMode: 'read-only' },
      { storeResultDocs: 'off' },
      { writeProtection: true },
      { savePassword: false }
    ];
    for (const patch of untested)
      expect({ patch, same: same(patch) }).toEqual({ patch, same: true });
  });
});

describe('the change checks', () => {
  it('a name or a color is not an engine change, and is display only', () => {
    const seed = seedDraft(VIEW);
    const renamed = { ...seed, name: 'New', color: '#000' };
    expect(engineFieldsChanged(renamed, seed)).toBe(false);
    expect(displayOnly(renamed, seed, NONE)).toBe(true);
  });

  it('any other field, or a Clear, is not display only', () => {
    const seed = seedDraft(VIEW);
    expect(engineFieldsChanged({ ...seed, resultCap: '1' }, seed)).toBe(true);
    expect(displayOnly({ ...seed, password: 'p' }, seed, NONE)).toBe(false);
    expect(displayOnly(seed, seed, new Set(['password']))).toBe(false);
  });
});

describe('generatePostgresqlName', () => {
  it('names the host, a port that is not 5432 and a database that is not postgres', () => {
    expect(generatePostgresqlName(draft(), new Set())).toBe('localhost');
    expect(
      generatePostgresqlName(draft({ host: 'db', port: '6000', database: 'sales' }), new Set())
    ).toBe('db:6000/sales');
  });

  it('adds a number for a name that is taken', () => {
    expect(generatePostgresqlName(draft(), new Set(['localhost', 'localhost (2)']))).toBe(
      'localhost (3)'
    );
  });
});
