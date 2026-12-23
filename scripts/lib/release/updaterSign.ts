/**
 * Signs a Tauri updater file with the updater key, with Node built-ins only, so the job that holds
 * the key needs no `node_modules` and runs no dependency code. It writes what `tauri signer sign`
 * writes, and `minisign.ts` checks it the way the app does.
 *
 * The key is a minisign secret key file, as `tauri signer generate` writes it and
 * `TAURI_SIGNING_PRIVATE_KEY` holds it: base64 of "untrusted comment: …" and a base64 line. That
 * line is `Ed`, `Sc`, `B2`, a 32-byte salt, the scrypt limits, then the key id, the secret key and
 * a checksum, XORed with the scrypt output of the password.
 */
import { createPrivateKey, createPublicKey, scryptSync, sign } from 'node:crypto';

export interface UpdaterKey {
  /** The 8-byte key id, as the files store it. */
  keyId: Buffer;
  /** The Ed25519 seed and public key. */
  seed: Buffer;
  publicKey: Buffer;
}

const HEADER = 6;
const SALT = 32;
const LIMITS = 16;
const SECRET = 8 + 64 + 32;

/**
 * The scrypt parameters libsodium picks from minisign's operation and memory limits
 * (`crypto_pwhash_scryptsalsa208sha256`'s `pickparams`), which rsign and minisign use.
 */
export function scryptParams(
  opsLimit: bigint,
  memLimit: bigint
): { N: number; r: number; p: number } {
  const ops = opsLimit < 32768n ? 32768n : opsLimit;
  const r = 8n;
  let nLog2 = 1n;
  let p: bigint;
  if (ops < memLimit / 32n) {
    p = 1n;
    const maxN = ops / (r * 4n);
    while (nLog2 < 63n && 1n << nLog2 <= maxN / 2n) nLog2++;
  } else {
    const maxN = memLimit / (r * 128n);
    while (nLog2 < 63n && 1n << nLog2 <= maxN / 2n) nLog2++;
    let maxRp = ops / 4n / (1n << nLog2);
    if (maxRp > 0x3fffffffn) maxRp = 0x3fffffffn;
    p = maxRp / r;
  }
  return { N: Number(1n << nLog2), r: Number(r), p: Number(p) };
}

/** Decrypts the updater key. Throws on a wrong password, by the key's own checksum. */
export function decodeUpdaterKey(base64File: string, password: string): UpdaterKey {
  const text = Buffer.from(base64File.trim(), 'base64').toString('utf8');
  const line = text.split('\n')[1]?.trim();
  if (!line) throw new Error('The updater key has no key line.');
  const raw = Buffer.from(line, 'base64');
  if (raw.length !== HEADER + SALT + LIMITS + SECRET) {
    throw new Error('The updater key is not a minisign secret key.');
  }
  const header = raw.subarray(0, HEADER).toString('latin1');
  if (header !== 'EdScB2') throw new Error(`The updater key has the header "${header}".`);
  const salt = raw.subarray(HEADER, HEADER + SALT);
  const opsLimit = raw.readBigUInt64LE(HEADER + SALT);
  const memLimit = raw.readBigUInt64LE(HEADER + SALT + 8);
  const { N, r, p } = scryptParams(opsLimit, memLimit);
  const stream = scryptSync(password, salt, SECRET, {
    N,
    r,
    p,
    maxmem: 128 * r * N + 64 * 1024 * 1024
  });
  const secret = Buffer.from(raw.subarray(HEADER + SALT + LIMITS));
  for (let i = 0; i < secret.length; i++) secret[i] = (secret[i] as number) ^ (stream[i] as number);
  const keyId = secret.subarray(0, 8);
  const seed = secret.subarray(8, 40);
  const publicKey = secret.subarray(40, 72);
  // The stored checksum is BLAKE2b-256, which Node does not offer. The key pair checks itself
  // instead: a wrong password gives a seed whose public key is not the stored one.
  if (!derivedPublicKey(seed).equals(publicKey)) {
    throw new Error('The updater key password is wrong, or the key is damaged.');
  }
  return { keyId: Buffer.from(keyId), seed: Buffer.from(seed), publicKey: Buffer.from(publicKey) };
}

/** The Ed25519 public key of a 32-byte seed. */
function derivedPublicKey(seed: Buffer): Buffer {
  const pkcs8 = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]);
  const key = createPublicKey(createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' }));
  return Buffer.from(key.export({ format: 'jwk' }).x as string, 'base64url');
}

/**
 * Why the updater files may not be signed: a file missing from the folder or from the builds'
 * lists, a list naming a file twice or a file that is not an updater file, or a file whose
 * SHA-256 is not the one its build recorded. Empty means each file is the one a build produced.
 */
export function updaterHashProblems(
  expected: readonly string[],
  lists: readonly Record<string, string>[],
  actual: Readonly<Record<string, string>>
): string[] {
  const problems: string[] = [];
  const recorded = new Map<string, string>();
  for (const list of lists) {
    for (const [name, hash] of Object.entries(list)) {
      if (recorded.has(name)) problems.push(`${name} is in two build lists.`);
      else if (!expected.includes(name)) problems.push(`${name} is not an updater file.`);
      else recorded.set(name, hash);
    }
  }
  for (const name of expected) {
    const want = recorded.get(name);
    const have = actual[name];
    if (want === undefined) problems.push(`No build recorded ${name}.`);
    else if (have === undefined) problems.push(`${name} is missing from the folder.`);
    else if (have !== want)
      problems.push(`${name} has SHA-256 ${have}, but its build recorded ${want}.`);
  }
  return problems;
}

/** The base64 public key file of `key`, as `plugins.updater.pubkey` holds it. */
export function publicKeyFile(key: UpdaterKey): string {
  const id = Buffer.from(key.keyId).reverse().toString('hex').toUpperCase();
  const line = Buffer.concat([Buffer.from('Ed'), key.keyId, key.publicKey]).toString('base64');
  return Buffer.from(`untrusted comment: minisign public key: ${id}\n${line}\n`).toString('base64');
}

/**
 * The `.sig` text for a file whose BLAKE2b-512 hash is `fileHash`: base64 of a minisign signature
 * file, prehashed, with the trusted comment Tauri writes.
 */
export function signUpdate(
  key: UpdaterKey,
  fileHash: Buffer,
  fileName: string,
  timestamp: number
): string {
  const privateKey = createPrivateKey({
    key: {
      kty: 'OKP',
      crv: 'Ed25519',
      d: key.seed.toString('base64url'),
      x: key.publicKey.toString('base64url')
    },
    format: 'jwk'
  });
  const comment = `timestamp:${timestamp}\tfile:${fileName}`;
  const signature = sign(null, fileHash, privateKey);
  const global = sign(null, Buffer.concat([signature, Buffer.from(comment, 'utf8')]), privateKey);
  const line = Buffer.concat([Buffer.from('ED'), key.keyId, signature]).toString('base64');
  const file = `untrusted comment: signature from tauri secret key\n${line}\ntrusted comment: ${comment}\n${global.toString('base64')}\n`;
  return Buffer.from(file).toString('base64');
}
