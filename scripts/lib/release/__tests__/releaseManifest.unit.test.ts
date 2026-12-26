import { describe, expect, it } from 'bun:test';
import { updaterAsset } from '../releaseDraft';
import {
  assetUrl,
  buildManifest,
  parseSha256sums,
  releaseSummary,
  sha256sums
} from '../releaseManifest';

const signaturesFor = (version: string) =>
  Object.fromEntries(
    ['windows-x86_64', 'linux-x86_64', 'linux-x86_64-deb', 'darwin-aarch64', 'darwin-x86_64'].map(
      (platform) => [`${updaterAsset(platform, version)}.sig`, `sig-${platform}\n`]
    )
  );

describe('buildManifest', () => {
  it('has the shape of the live v2.3.0 manifest: keys, platforms in order, absolute URLs', () => {
    const manifest = buildManifest({
      version: '2.3.0',
      notes: 'A summary.',
      pubDate: '2026-12-10T21:30:59.327Z',
      signatures: signaturesFor('2.3.0')
    });
    expect(Object.keys(manifest)).toEqual(['version', 'notes', 'pub_date', 'platforms']);
    expect(manifest.version).toBe('v2.3.0');
    expect(Object.keys(manifest.platforms)).toEqual([
      'windows-x86_64',
      'linux-x86_64',
      'linux-x86_64-deb',
      'darwin-aarch64',
      'darwin-x86_64'
    ]);
    expect(manifest.platforms['windows-x86_64']).toEqual({
      url: 'https://github.com/Kontsedal/monghoul-public/releases/download/v2.3.0/Monghoul_2.3.0_x64-setup.exe',
      signature: 'sig-windows-x86_64'
    });
    expect(manifest.platforms['darwin-x86_64']?.url).toBe(
      'https://github.com/Kontsedal/monghoul-public/releases/download/v2.3.0/Monghoul_x64.app.tar.gz'
    );
  });

  it('gives Windows the NSIS setup exe even when the MSI and its signature are there', () => {
    const signatures = { ...signaturesFor('3.0.0'), 'Monghoul_3.0.0_x64_en-US.msi.sig': 'msi' };
    const manifest = buildManifest({ version: '3.0.0', notes: '', pubDate: 'x', signatures });
    expect(manifest.platforms['windows-x86_64']?.url.endsWith('_x64-setup.exe')).toBe(true);
    expect(manifest.platforms['windows-x86_64']?.signature).toBe('sig-windows-x86_64');
  });

  it('builds a pre-release manifest under the pre-release tag', () => {
    const manifest = buildManifest({
      version: '3.0.0-rc.1',
      notes: '',
      pubDate: 'x',
      signatures: signaturesFor('3.0.0-rc.1')
    });
    expect(manifest.version).toBe('v3.0.0-rc.1');
    expect(manifest.platforms['linux-x86_64']?.url).toBe(
      assetUrl('3.0.0-rc.1', 'Monghoul_3.0.0-rc.1_amd64.AppImage')
    );
    expect(manifest.platforms['linux-x86_64']?.url).toContain('/download/v3.0.0-rc.1/');
  });

  it('refuses to leave a platform out when its signature is missing or empty', () => {
    const signatures = signaturesFor('3.0.0');
    delete signatures['Monghoul_x64.app.tar.gz.sig'];
    expect(() => buildManifest({ version: '3.0.0', notes: '', pubDate: 'x', signatures })).toThrow(
      'Monghoul_x64.app.tar.gz.sig is missing or empty'
    );
    const empty = { ...signaturesFor('3.0.0'), 'Monghoul_3.0.0_amd64.AppImage.sig': ' \n' };
    expect(() =>
      buildManifest({ version: '3.0.0', notes: '', pubDate: 'x', signatures: empty })
    ).toThrow('AppImage.sig');
  });
});

describe('releaseSummary', () => {
  it('takes the prose between the title and the first section, on one line', () => {
    const log =
      'Monghoul 3.0.0\n\nMonghoul is open source.\nIt is free.\n\n## Highlights\n\n- **A** — B.\n';
    expect(releaseSummary(log)).toBe('Monghoul is open source. It is free.');
    expect(releaseSummary(log.replace(/\n/g, '\r\n'))).toBe('Monghoul is open source. It is free.');
    expect(releaseSummary('Monghoul 3.0.1\n')).toBe('');
  });
});

describe('SHA256SUMS', () => {
  const a = 'a'.repeat(64);
  const b = 'b'.repeat(64);

  it('writes sha256sum lines sorted by name, and reads them back', () => {
    const text = sha256sums({ 'z.deb': a, 'latest.json': b });
    expect(text).toBe(`${b}  latest.json\n${a}  z.deb\n`);
    expect(parseSha256sums(text)).toEqual({ sums: { 'latest.json': b, 'z.deb': a }, problems: [] });
  });

  it('reads the binary-mode marker and CRLF, and names a broken or repeated line', () => {
    expect(parseSha256sums(`${a} *x.exe\r\n`).sums).toEqual({ 'x.exe': a });
    const { problems } = parseSha256sums(`${a}  x.exe\nnot a line\n${b}  x.exe\n`);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain('line 2');
    expect(problems[1]).toContain('twice');
  });
});
