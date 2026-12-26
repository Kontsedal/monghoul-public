import { describe, expect, it } from 'bun:test';
import { createHash, generateKeyPairSync, type KeyObject, sign } from 'node:crypto';
import { blake2b } from '../minisign';
import {
  CHECKSUMS,
  isPrerelease,
  MANIFEST,
  PKGBUILD,
  releaseAssets,
  updaterAsset
} from '../releaseDraft';
import { buildManifest, sha256sums } from '../releaseManifest';
import { type ReleaseContents, verifyRelease } from '../releaseVerify';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');

/** A minisign key made for these tests, in the form `tauri.conf.json` holds it. */
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const KEY_ID = Buffer.from('0123456789abcdef', 'hex');
const rawKey = Buffer.from(publicKey.export({ format: 'jwk' }).x as string, 'base64url');
const PUBLIC_KEY = Buffer.from(
  `untrusted comment: minisign public key: EFCDAB8967452301\n${Buffer.concat([Buffer.from('Ed'), KEY_ID, rawKey]).toString('base64')}\n`
).toString('base64');

/** The `.sig` text Tauri writes for `bytes`: base64 of a minisign signature file. */
function minisign(
  bytes: string,
  options: { algorithm?: string; keyId?: Buffer; comment?: string; key?: KeyObject } = {}
): string {
  const algorithm = options.algorithm ?? 'ED';
  const comment = options.comment ?? 'timestamp:1796927154\tfile:x\tversion:3.0.0';
  const key = options.key ?? privateKey;
  const message = algorithm === 'ED' ? blake2b(Buffer.from(bytes)) : Buffer.from(bytes);
  const signature = sign(null, message, key);
  const global = sign(null, Buffer.concat([signature, Buffer.from(comment)]), key);
  const line = Buffer.concat([Buffer.from(algorithm), options.keyId ?? KEY_ID, signature]);
  const file = `untrusted comment: signature from tauri secret key\n${line.toString('base64')}\ntrusted comment: ${comment}\n${global.toString('base64')}\n`;
  return Buffer.from(file).toString('base64');
}

/** The updater assets of `version`. Each one's bytes in these tests are its name. */
const updaterAssets = (version: string) =>
  ['windows-x86_64', 'linux-x86_64', 'linux-x86_64-deb', 'darwin-aarch64', 'darwin-x86_64'].map(
    (platform) => updaterAsset(platform, version)
  );

/** A complete, correct release for `version`, the way `release-assemble.ts` leaves a folder. */
function complete(version: string): ReleaseContents {
  const names = releaseAssets(version);
  const texts: Record<string, string> = {};
  const blake2bHashes: Record<string, string> = {};
  for (const asset of updaterAssets(version)) {
    texts[`${asset}.sig`] = minisign(asset);
    blake2bHashes[asset] = blake2b(Buffer.from(asset)).toString('hex');
  }
  texts[MANIFEST] = JSON.stringify(
    buildManifest({
      version,
      notes: 'A summary.',
      pubDate: '2026-12-20T00:00:00Z',
      signatures: texts
    })
  );
  const deb = updaterAsset('linux-x86_64-deb', version);
  if (names.includes(PKGBUILD)) {
    texts[PKGBUILD] = `pkgver=${version}\nsha256sums=('${sha(deb)}')\n`;
  }
  const hashes: Record<string, string> = {};
  for (const name of names) if (name !== CHECKSUMS) hashes[name] = sha(texts[name] ?? name);
  texts[CHECKSUMS] = sha256sums(hashes);
  hashes[CHECKSUMS] = sha(texts[CHECKSUMS]);
  return {
    version,
    markedPrerelease: isPrerelease(version),
    names,
    texts,
    hashes,
    updater: { publicKey: PUBLIC_KEY, blake2b: blake2bHashes }
  };
}

/** `release` with `latest.json` edited. */
function withManifest(release: ReleaseContents, edit: (m: any) => void): ReleaseContents {
  const manifest = JSON.parse(release.texts[MANIFEST] as string);
  edit(manifest);
  return { ...release, texts: { ...release.texts, [MANIFEST]: JSON.stringify(manifest) } };
}

describe('verifyRelease', () => {
  it('passes a complete final release and a complete release candidate', () => {
    expect(verifyRelease(complete('3.0.0'))).toEqual([]);
    expect(verifyRelease(complete('3.0.0-rc.1'))).toEqual([]);
  });

  it('refuses a PKGBUILD that names another deb', () => {
    const release = complete('3.0.0');
    const text = `pkgver=2.3.0\nsha256sums=('${sha('other')}')\n`;
    const problems = verifyRelease({ ...release, texts: { ...release.texts, [PKGBUILD]: text } });
    expect(problems).toContain('PKGBUILD names 2.3.0, not 3.0.0.');
    expect(problems.join('\n')).toContain('does not hold the SHA-256 of the deb');
  });

  it('names a missing asset and an asset that is not part of a release', () => {
    const release = complete('3.0.0');
    const missing = { ...release, names: release.names.filter((n) => !n.endsWith('_x64.dmg')) };
    expect(verifyRelease(missing)).toContain('Missing: Monghoul_3.0.0_x64.dmg');
    const extra = { ...release, names: [...release.names, 'data.tar.gz'] };
    expect(verifyRelease(extra).join('\n')).toContain('Not part of a release: data.tar.gz');
  });

  it('refuses a release candidate marked final, and a final marked as a pre-release', () => {
    expect(verifyRelease({ ...complete('3.0.0-rc.1'), markedPrerelease: false })[0]).toContain(
      'must be marked a pre-release'
    );
    expect(verifyRelease({ ...complete('3.0.0'), markedPrerelease: true })[0]).toContain(
      'must not be marked a pre-release'
    );
  });

  it('refuses an empty signature file', () => {
    const release = complete('3.0.0');
    const sig = 'Monghoul_3.0.0_amd64.AppImage.sig';
    expect(verifyRelease({ ...release, texts: { ...release.texts, [sig]: '' } })).toContain(
      `${sig} is empty.`
    );
  });

  it('refuses a manifest signature that is not the text of the .sig asset', () => {
    const release = withManifest(complete('3.0.0'), (m) => {
      m.platforms['darwin-aarch64'].signature = 'forged';
    });
    expect(verifyRelease(release)).toContain(
      'darwin-aarch64 signature is not the text of Monghoul_aarch64.app.tar.gz.sig.'
    );
  });

  it('refuses an MSI named for Windows, with a message that says why', () => {
    const release = withManifest(complete('3.0.0'), (m) => {
      m.platforms['windows-x86_64'].url = m.platforms['windows-x86_64'].url.replace(
        '_x64-setup.exe',
        '_x64_en-US.msi'
      );
    });
    expect(verifyRelease(release).join('\n')).toContain('names the MSI for Windows');
  });

  it('refuses a URL to a file the release does not hold, or to another tag', () => {
    const release = complete('3.0.0');
    const missingAsset = withManifest(release, (m) => {
      m.platforms['linux-x86_64'].url = m.platforms['linux-x86_64'].url.replace(
        '.AppImage',
        '.AppImage.tar.gz'
      );
    });
    expect(verifyRelease(missingAsset).join('\n')).toContain('which is not an asset');
    const otherTag = withManifest(release, (m) => {
      m.platforms['darwin-x86_64'].url = m.platforms['darwin-x86_64'].url.replace(
        'v3.0.0',
        'v2.3.0'
      );
    });
    expect(verifyRelease(otherTag).join('\n')).toContain('darwin-x86_64 URL is');
  });

  it('refuses a manifest for another version, with a missing platform, or that is not JSON', () => {
    const release = complete('3.0.0');
    expect(verifyRelease(withManifest(release, (m) => (m.version = 'v2.3.0')))).toContain(
      'latest.json names v2.3.0, not v3.0.0.'
    );
    const noLinux = withManifest(release, (m) => delete m.platforms['linux-x86_64']);
    expect(verifyRelease(noLinux)).toContain(
      'latest.json has no linux-x86_64, so its users get no update.'
    );
    const broken = { ...release, texts: { ...release.texts, [MANIFEST]: '{' } };
    expect(verifyRelease(broken)).toContain('latest.json is not valid JSON.');
  });

  it('refuses a file whose hash is not its SHA256SUMS line, and a file the sums leave out', () => {
    const release = complete('3.0.0');
    const setup = updaterAsset('windows-x86_64', '3.0.0');
    const changed = { ...release, hashes: { ...release.hashes, [setup]: sha('other bytes') } };
    expect(verifyRelease(changed)).toContain(`${setup} does not match its SHA256SUMS line.`);
    const lines = (release.texts[CHECKSUMS] as string)
      .split('\n')
      .filter((l) => !l.endsWith('.rpm'));
    const short = { ...release, texts: { ...release.texts, [CHECKSUMS]: lines.join('\n') } };
    expect(verifyRelease(short)).toContain('SHA256SUMS does not list Monghoul-3.0.0-1.x86_64.rpm.');
  });

  it('holds a .sig for the five updater files and for nothing else', () => {
    for (const version of ['3.0.0', '3.0.0-rc.1']) {
      const sigs = releaseAssets(version).filter((name) => name.endsWith('.sig'));
      expect(sigs).toEqual(
        updaterAssets(version)
          .map((asset) => `${asset}.sig`)
          .sort()
      );
    }
  });

  describe('a .sig beside a file the updater does not download', () => {
    /** `release` with one more asset, `name`, that SHA256SUMS lists, so only the .sig is wrong. */
    const withExtra = (release: ReleaseContents, name: string, text: string): ReleaseContents => {
      const hashes = { ...release.hashes, [name]: sha(text) };
      const { [CHECKSUMS]: _old, ...covered } = hashes;
      const sums = sha256sums(covered);
      return {
        ...release,
        names: [...release.names, name].sort(),
        texts: { ...release.texts, [name]: text, [CHECKSUMS]: sums },
        hashes: { ...hashes, [CHECKSUMS]: sha(sums) }
      };
    };

    it('refuses one that a throwaway key made, as a build leg leaves it', () => {
      const throwaway = generateKeyPairSync('ed25519').privateKey;
      for (const deb of ['Monghoul-3.0.0-1.x86_64.rpm', 'Monghoul_3.0.0_x64_en-US.msi']) {
        const sig = minisign(deb, { key: throwaway });
        const problems = verifyRelease(withExtra(complete('3.0.0'), `${deb}.sig`, sig));
        expect(problems).toContain(`${deb}.sig is not the signature of an updater file.`);
      }
    });

    it('refuses one that the updater key made too: only the updater files carry a .sig', () => {
      const deb = 'Monghoul-3.0.0-1.x86_64.rpm';
      const problems = verifyRelease(withExtra(complete('3.0.0'), `${deb}.sig`, minisign(deb)));
      expect(problems).toContain(`${deb}.sig is not the signature of an updater file.`);
    });
  });

  describe('the updater signatures', () => {
    const setup = updaterAsset('windows-x86_64', '3.0.0');
    const withSig = (release: ReleaseContents, sig: string): ReleaseContents => ({
      ...release,
      texts: { ...release.texts, [`${setup}.sig`]: sig }
    });
    /** The signature file of `sig`, with `edit` applied to its lines. */
    const editSig = (sig: string, edit: (lines: string[]) => void) => {
      const lines = Buffer.from(sig, 'base64').toString('utf8').split('\n');
      edit(lines);
      return Buffer.from(lines.join('\n')).toString('base64');
    };

    it('refuses a file whose bytes changed after it was signed', () => {
      const release = complete('3.0.0');
      const changed = {
        ...release,
        updater: {
          ...release.updater,
          blake2b: {
            ...release.updater.blake2b,
            [setup]: blake2b(Buffer.from('other')).toString('hex')
          }
        }
      };
      expect(verifyRelease(changed)).toContain(
        `${setup}.sig does not verify: its signature does not match the file and the updater key.`
      );
    });

    it('refuses a signature with one byte changed', () => {
      const release = complete('3.0.0');
      const sig = editSig(release.texts[`${setup}.sig`] as string, (lines) => {
        const raw = Buffer.from(lines[1] as string, 'base64');
        raw[20] = (raw[20] as number) ^ 1;
        lines[1] = raw.toString('base64');
      });
      expect(verifyRelease(withSig(release, sig))).toContain(
        `${setup}.sig does not verify: its signature does not match the file and the updater key.`
      );
    });

    it('refuses a trusted comment that was edited after signing', () => {
      const release = complete('3.0.0');
      const sig = editSig(release.texts[`${setup}.sig`] as string, (lines) => {
        lines[2] = `${lines[2]}\tfile:other.exe`;
      });
      expect(verifyRelease(withSig(release, sig))).toContain(
        `${setup}.sig does not verify: its trusted comment is not covered by its global signature.`
      );
    });

    it('refuses a signature made with another key id', () => {
      const release = complete('3.0.0');
      const sig = minisign(setup, { keyId: Buffer.from('fedcba9876543210', 'hex') });
      expect(verifyRelease(withSig(release, sig))).toContain(
        `${setup}.sig does not verify: it was made with the key fedcba9876543210, not the updater key 0123456789abcdef.`
      );
    });

    it('refuses a signature from another key that claims the updater key id', () => {
      const release = complete('3.0.0');
      const other = generateKeyPairSync('ed25519').privateKey;
      for (const asset of updaterAssets('3.0.0')) {
        const forged = {
          ...release,
          texts: { ...release.texts, [`${asset}.sig`]: minisign(asset, { key: other }) }
        };
        expect(verifyRelease(forged)).toContain(
          `${asset}.sig does not verify: its signature does not match the file and the updater key.`
        );
      }
    });

    it('refuses a truncated signature', () => {
      const release = complete('3.0.0');
      const whole = release.texts[`${setup}.sig`] as string;
      const file = Buffer.from(whole, 'base64').toString('utf8');
      const cut = Buffer.from(file.slice(0, Math.floor(file.length / 2))).toString('base64');
      const problems = verifyRelease(withSig(release, cut)).join('\n');
      expect(problems).toContain(`${setup}.sig does not verify:`);
      const shortLine = editSig(whole, (lines) => {
        lines[1] = (lines[1] as string).slice(0, -8);
      });
      expect(verifyRelease(withSig(release, shortLine)).join('\n')).toContain(
        `${setup}.sig does not verify:`
      );
    });

    it('refuses a legacy signature of the file itself', () => {
      const release = complete('3.0.0');
      expect(verifyRelease(withSig(release, minisign(setup, { algorithm: 'Ed' })))).toContain(
        `${setup}.sig does not verify: it uses the "Ed" algorithm, not the prehashed "ED" that Tauri writes.`
      );
    });

    it('refuses a signature that is not a minisign file, and an asset with no hash', () => {
      const release = complete('3.0.0');
      expect(verifyRelease(withSig(release, 'c2lnbmF0dXJl')).join('\n')).toContain(
        `${setup}.sig does not verify: it cannot be read`
      );
      const { [setup]: _gone, ...rest } = release.updater.blake2b;
      expect(
        verifyRelease({ ...release, updater: { ...release.updater, blake2b: rest } })
      ).toContain(`${setup} has no BLAKE2b-512 hash, so ${setup}.sig cannot be checked.`);
    });
  });

  it('refuses a version that is not one', () => {
    expect(verifyRelease({ ...complete('3.0.0'), version: '3.0' })).toEqual([
      '3.0 is not a version.'
    ]);
  });
});
