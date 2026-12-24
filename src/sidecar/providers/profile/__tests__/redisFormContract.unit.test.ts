import { describe, expect, it } from 'bun:test';
import { redisProfileInputSchema } from '@sidecar/providers/profile/profileInputSchema';
import {
  type RedisDraft,
  redisProfileInputOf,
  seedRedisDraft,
  validateRedisDraft
} from '../../../../renderer/features/modals/system/connectionModal/redis/redisForm.draft';

/**
 * The Redis form against the server's schema: every draft the form's checks pass builds a profile
 * input the strict schema takes, so the form and the schema cannot drift. The client's draft file
 * is imported by its path: it reads only shared types and limits.
 */

const base = seedRedisDraft(undefined);
const FILES = { caPath: '/ca.crt', clientCertPath: '/c.crt', clientKeyPath: '/c.key' };

const DRAFTS: [string, Partial<RedisDraft>][] = [
  ['the defaults', {}],
  ['TLS off with kept files and the switch', { ...FILES, skipHostCheck: true }],
  ['the system CAs', { tlsMode: 'verify-system' }],
  ['the system CAs with a kept CA file', { tlsMode: 'verify-system', caPath: '/ca.crt' }],
  [
    'the system CAs, mutual TLS, no host check',
    { ...FILES, tlsMode: 'verify-system', skipHostCheck: true }
  ],
  ['a CA file', { tlsMode: 'verify-ca', caPath: '/ca.crt' }],
  ['a CA file and mutual TLS', { ...FILES, tlsMode: 'verify-ca' }],
  [
    'SSH with a password',
    { sshEnabled: true, sshHost: 'bastion', sshUsername: 'u', sshPassword: 'p' }
  ],
  [
    'SSH with a key',
    {
      sshEnabled: true,
      sshHost: 'bastion',
      sshUsername: 'u',
      sshAuthMethod: 'privateKey',
      sshPrivateKeyPath: '~/.ssh/k'
    }
  ],
  ['an ACL user and a password', { username: 'app', password: 'pw' }],
  [
    'database 65535 and the limits',
    { database: '65535', scanCount: '5000', queryTimeoutSeconds: '600' }
  ],
  [
    'read-only, no separator, every database',
    { accessMode: 'read-only', keySeparator: '', databaseFilter: 'all' }
  ]
];

describe('the Redis form and the schema', () => {
  for (const [name, patch] of DRAFTS) {
    it(`${name}: the checks pass and the schema takes the input`, () => {
      const draft = { ...base, ...patch };
      expect(validateRedisDraft(draft)).toEqual({});
      const input = redisProfileInputOf(draft, new Set(), 'Cache');
      const parsed = redisProfileInputSchema.safeParse(input);
      expect(parsed.success ? 'ok' : JSON.stringify(parsed.error.issues)).toBe('ok');
    });
  }

  it('a URL in Host fails the form before the schema refuses it', () => {
    const draft = { ...base, host: 'redis://:pw@h' };
    expect(validateRedisDraft(draft).host).toBeDefined();
    expect(
      redisProfileInputSchema.safeParse(redisProfileInputOf(draft, new Set(), 'C')).success
    ).toBe(false);
  });
});
