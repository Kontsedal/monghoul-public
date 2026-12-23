/**
 * Checks a Tauri updater signature against the updater public key.
 *
 * Tauri signs with minisign. `plugins.updater.pubkey` in `tauri.conf.json` and every `.sig` file
 * are base64 of a minisign file. A signature is Ed25519 over the BLAKE2b-512 hash of the file, and
 * a second, global signature covers the signature and its trusted comment.
 */
import { createHash, createPublicKey, type KeyObject, verify } from 'node:crypto';
import { createReadStream } from 'node:fs';

/** The algorithm tag of a prehashed signature. The legacy tag `Ed` signs the file itself. */
const PREHASHED = 'ED';
const KEY_TAG = 'Ed';

export interface MinisignPublicKey {
  /** The key id, as the 8 bytes in the file, in hex. */
  keyId: string;
  key: KeyObject;
}

interface MinisignSignature {
  algorithm: string;
  keyId: string;
  signature: Buffer;
  trustedComment: string;
  globalSignature: Buffer;
}

/** The second line of a minisign file, decoded. */
function payloadLine(text: string, what: string): Buffer {
  const line = text.split('\n')[1]?.trim();
  if (!line) throw new Error(`${what} has no key or signature line.`);
  return Buffer.from(line, 'base64');
}

/** The public key in `plugins.updater.pubkey`: base64 of a minisign public key file. */
export function parsePublicKey(base64File: string): MinisignPublicKey {
  const raw = payloadLine(Buffer.from(base64File, 'base64').toString('utf8'), 'The public key');
  if (raw.length !== 42 || raw.subarray(0, 2).toString('latin1') !== KEY_TAG) {
    throw new Error('The public key is not a minisign Ed25519 key.');
  }
  const key = createPublicKey({
    key: { kty: 'OKP', crv: 'Ed25519', x: raw.subarray(10).toString('base64url') },
    format: 'jwk'
  });
  return { keyId: raw.subarray(2, 10).toString('hex'), key };
}

/** A `.sig` file of a Tauri build: base64 of a minisign signature file. */
function parseSignature(base64File: string): MinisignSignature {
  const lines = Buffer.from(base64File.trim(), 'base64').toString('utf8').split('\n');
  const raw = payloadLine(lines.join('\n'), 'The signature');
  const comment = lines[2] ?? '';
  const prefix = 'trusted comment: ';
  if (raw.length !== 74 || !comment.startsWith(prefix) || !lines[3]?.trim()) {
    throw new Error('it is not a minisign signature file.');
  }
  return {
    algorithm: raw.subarray(0, 2).toString('latin1'),
    keyId: raw.subarray(2, 10).toString('hex'),
    signature: raw.subarray(10),
    trustedComment: comment.slice(prefix.length),
    globalSignature: Buffer.from(lines[3].trim(), 'base64')
  };
}

/** The BLAKE2b-512 hash of a file, read as a stream so an installer is not held whole. */
export async function blake2bFile(path: string): Promise<Buffer> {
  const hash = createHash('blake2b512');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest();
}

/** The BLAKE2b-512 hash of bytes in memory. */
export function blake2b(bytes: Uint8Array): Buffer {
  return createHash('blake2b512').update(bytes).digest();
}

/**
 * Why `sigText` is not a valid signature of the file whose BLAKE2b-512 hash is `fileHash`, or
 * null when it is. Only a prehashed signature is taken, which is what Tauri writes.
 */
export function signatureProblem(
  sigText: string,
  publicKey: MinisignPublicKey,
  fileHash: Buffer
): string | null {
  let sig: MinisignSignature;
  try {
    sig = parseSignature(sigText);
  } catch (error) {
    return `it cannot be read: ${(error as Error).message}`;
  }
  if (sig.algorithm !== PREHASHED) {
    return `it uses the "${sig.algorithm}" algorithm, not the prehashed "${PREHASHED}" that Tauri writes.`;
  }
  if (sig.keyId !== publicKey.keyId) {
    return `it was made with the key ${sig.keyId}, not the updater key ${publicKey.keyId}.`;
  }
  if (!verify(null, fileHash, publicKey.key, sig.signature)) {
    return 'its signature does not match the file and the updater key.';
  }
  const signed = Buffer.concat([sig.signature, Buffer.from(sig.trustedComment, 'utf8')]);
  if (!verify(null, signed, publicKey.key, sig.globalSignature)) {
    return 'its trusted comment is not covered by its global signature.';
  }
  return null;
}
