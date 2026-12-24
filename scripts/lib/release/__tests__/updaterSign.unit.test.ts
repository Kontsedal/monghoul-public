import { describe, expect, it } from 'bun:test';
import { createPublicKey, generateKeyPairSync, randomBytes, scryptSync } from 'node:crypto';
import { blake2b, parsePublicKey, signatureProblem } from '../minisign';
import {
  decodeUpdaterKey,
  publicKeyFile,
  scryptParams,
  signUpdate,
  updaterHashProblems
} from '../updaterSign';

const OPS = 1048576n;
const MEM = 33554432n;

/**
 * A minisign secret key file as `tauri signer generate` writes it, made here so no key is
 * committed. The checksum bytes are random: the decoder checks the key pair instead.
 */
function keyFile(password: string): { file: string; seed: Buffer; keyId: Buffer } {
  const { privateKey } = generateKeyPairSync('ed25519');
  const seed = Buffer.from(privateKey.export({ format: 'jwk' }).d as string, 'base64url');
  const pub = Buffer.from(
    createPublicKey(privateKey).export({ format: 'jwk' }).x as string,
    'base64url'
  );
  const keyId = randomBytes(8);
  const salt = randomBytes(32);
  const limits = Buffer.alloc(16);
  limits.writeBigUInt64LE(OPS, 0);
  limits.writeBigUInt64LE(MEM, 8);
  const secret = Buffer.concat([keyId, seed, pub, randomBytes(32)]);
  const { N, r, p } = scryptParams(OPS, MEM);
  const stream = scryptSync(password, salt, secret.length, { N, r, p, maxmem: 256 * 1024 * 1024 });
  for (let i = 0; i < secret.length; i++) secret[i] = (secret[i] as number) ^ (stream[i] as number);
  const line = Buffer.concat([Buffer.from('EdScB2'), salt, limits, secret]).toString('base64');
  const text = `untrusted comment: rsign encrypted secret key\n${line}\n`;
  return { file: Buffer.from(text).toString('base64'), seed, keyId };
}

describe('updater signing with Node built-ins', () => {
  it('picks the scrypt parameters libsodium picks', () => {
    expect(scryptParams(OPS, MEM)).toEqual({ N: 32768, r: 8, p: 1 });
    expect(scryptParams(33554432n, 1073741824n)).toEqual({ N: 1048576, r: 8, p: 1 });
  });

  it('decrypts the key with its password, and refuses a wrong one', () => {
    const made = keyFile('the password');
    const key = decodeUpdaterKey(made.file, 'the password');
    expect(key.seed.equals(made.seed)).toBe(true);
    expect(key.keyId.equals(made.keyId)).toBe(true);
    expect(() => decodeUpdaterKey(made.file, 'another password')).toThrow('password is wrong');
  });

  it('writes a signature the app would take, and one for another file fails', () => {
    const made = keyFile('pw');
    const key = decodeUpdaterKey(made.file, 'pw');
    const publicKey = parsePublicKey(publicKeyFile(key));
    const file = Buffer.from('the bytes of an installer');
    const sig = signUpdate(key, blake2b(file), 'Monghoul_3.0.0_x64-setup.exe', 1_800_000_000);
    expect(signatureProblem(sig, publicKey, blake2b(file))).toBeNull();
    expect(signatureProblem(sig, publicKey, blake2b(Buffer.from('other bytes')))).not.toBeNull();
    const text = Buffer.from(sig, 'base64').toString('utf8');
    expect(text).toContain(
      'trusted comment: timestamp:1800000000\tfile:Monghoul_3.0.0_x64-setup.exe'
    );
  });
});

describe('updaterHashProblems: the sign job takes only what the builds produced', () => {
  const expected = ['a.exe', 'b.AppImage'];
  const lists: Record<string, string>[] = [{ 'a.exe': 'aa' }, { 'b.AppImage': 'bb' }];

  it('passes when each file matches its build list', () => {
    expect(updaterHashProblems(expected, lists, { 'a.exe': 'aa', 'b.AppImage': 'bb' })).toEqual([]);
  });

  it('refuses a changed file, a missing file, an unrecorded file and an unknown entry', () => {
    expect(
      updaterHashProblems(expected, lists, { 'a.exe': 'xx', 'b.AppImage': 'bb' })[0]
    ).toContain('its build recorded');
    expect(updaterHashProblems(expected, lists, { 'a.exe': 'aa' })[0]).toContain('missing');
    expect(
      updaterHashProblems(expected, lists.slice(0, 1), { 'a.exe': 'aa', 'b.AppImage': 'bb' })[0]
    ).toContain('No build recorded');
    expect(
      updaterHashProblems(expected, [...lists, { 'c.dmg': 'cc' }], {
        'a.exe': 'aa',
        'b.AppImage': 'bb'
      })[0]
    ).toContain('not an updater file');
    expect(
      updaterHashProblems(expected, [...lists, { 'a.exe': 'aa' }], {
        'a.exe': 'aa',
        'b.AppImage': 'bb'
      })[0]
    ).toContain('two build lists');
  });
});
