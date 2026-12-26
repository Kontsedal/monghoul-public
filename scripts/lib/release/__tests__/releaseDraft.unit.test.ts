import { describe, expect, it } from 'bun:test';
import {
  assertDeletableDraft,
  BUILD_TARGETS,
  baseVersion,
  compareVersions,
  expectedAssets,
  isPrerelease,
  type ListedRelease,
  type Lookup,
  lookupOf,
  nextPatch,
  notesFile,
  orderProblems,
  publishFlags,
  type Release,
  releaseAssets,
  sameText,
  staleDrafts,
  type TagFacts,
  tagProblems,
  UPDATER_PLATFORMS,
  updaterAsset,
  versionOfTag,
  withWorkingVersion
} from '../releaseDraft';

/** The 17 files v2.3.0 holds in Kontsedal/monghoul-public. */
const LIVE_2_3_0 = [
  'latest.json',
  'Monghoul-2.3.0-1.x86_64.rpm',
  'Monghoul-2.3.0-1.x86_64.rpm.sig',
  'Monghoul_2.3.0_aarch64.dmg',
  'Monghoul_2.3.0_amd64.AppImage',
  'Monghoul_2.3.0_amd64.AppImage.sig',
  'Monghoul_2.3.0_amd64.deb',
  'Monghoul_2.3.0_amd64.deb.sig',
  'Monghoul_2.3.0_x64-setup.exe',
  'Monghoul_2.3.0_x64-setup.exe.sig',
  'Monghoul_2.3.0_x64.dmg',
  'Monghoul_2.3.0_x64_en-US.msi',
  'Monghoul_2.3.0_x64_en-US.msi.sig',
  'Monghoul_aarch64.app.tar.gz',
  'Monghoul_aarch64.app.tar.gz.sig',
  'Monghoul_x64.app.tar.gz',
  'Monghoul_x64.app.tar.gz.sig'
];

/** v2.3.0 signed these with the updater key. From 3.0.0 a build leg's throwaway key signs them. */
const NOT_UPDATER_SIGS = ['Monghoul-2.3.0-1.x86_64.rpm.sig', 'Monghoul_2.3.0_x64_en-US.msi.sig'];

describe('expectedAssets', () => {
  it('names every installer and updater file exactly as the live v2.3.0 release does', () => {
    const built = Object.values(expectedAssets('2.3.0')).flat();
    const kept = LIVE_2_3_0.filter((name) => !NOT_UPDATER_SIGS.includes(name));
    expect([...built, 'latest.json'].sort()).toEqual(kept.sort());
  });

  it('keeps no .sig beside the deb, the rpm or the MSI', () => {
    const built = Object.values(expectedAssets('2.3.0')).flat();
    for (const name of NOT_UPDATER_SIGS) expect(built).not.toContain(name);
  });

  it('gives each of the four build legs its own files', () => {
    const assets = expectedAssets('3.0.0');
    expect(Object.keys(assets).sort()).toEqual([...BUILD_TARGETS].sort());
    expect(assets['mac-arm64']).toEqual([
      'Monghoul_3.0.0_aarch64.dmg',
      'Monghoul_aarch64.app.tar.gz',
      'Monghoul_aarch64.app.tar.gz.sig'
    ]);
    expect(assets['win-x64']).toContain('Monghoul_3.0.0_x64_en-US.msi');
  });

  it('leaves the MSI out of a pre-release, because WiX takes only a numeric version', () => {
    const windows = expectedAssets('3.0.0-rc.1')['win-x64'];
    expect(windows).toEqual([
      'Monghoul_3.0.0-rc.1_x64-setup.exe',
      'Monghoul_3.0.0-rc.1_x64-setup.exe.sig'
    ]);
  });

  it('adds the manifest, the checksums, the two SBOMs and the PKGBUILD to a complete release', () => {
    const all = releaseAssets('3.0.0');
    expect(all).toHaveLength(14 + 5);
    expect(all).toContain('SHA256SUMS');
    expect(all).toContain('Monghoul_3.0.0_sbom-npm.cdx.json');
    expect(all).toContain('Monghoul_3.0.0_sbom-cargo.cdx.json');
    expect(all).toContain('PKGBUILD');
    expect(releaseAssets('3.0.0-rc.1')).toHaveLength(13 + 4);
  });
});

describe('updaterAsset', () => {
  it('points Windows at the NSIS setup exe, never the MSI', () => {
    expect(updaterAsset('windows-x86_64', '3.0.0')).toBe('Monghoul_3.0.0_x64-setup.exe');
    expect(updaterAsset('linux-x86_64', '3.0.0')).toBe('Monghoul_3.0.0_amd64.AppImage');
    expect(updaterAsset('linux-x86_64-deb', '3.0.0')).toBe('Monghoul_3.0.0_amd64.deb');
    expect(updaterAsset('darwin-aarch64', '3.0.0')).toBe('Monghoul_aarch64.app.tar.gz');
    expect(updaterAsset('darwin-x86_64', '3.0.0')).toBe('Monghoul_x64.app.tar.gz');
  });

  it('names an asset of the leg that builds each platform', () => {
    for (const [platform, target] of Object.entries(UPDATER_PLATFORMS)) {
      expect(expectedAssets('3.0.0')[target]).toContain(updaterAsset(platform, '3.0.0'));
    }
    expect(() => updaterAsset('windows-aarch64', '3.0.0')).toThrow('Unknown updater platform');
  });
});

describe('versions', () => {
  it('reads a tag, and refuses one that is not v plus a version', () => {
    expect(versionOfTag('v3.0.0')).toBe('3.0.0');
    expect(versionOfTag('v3.0.0-rc.1')).toBe('3.0.0-rc.1');
    expect(versionOfTag('3.0.0')).toBeNull();
    expect(versionOfTag('v3.0')).toBeNull();
    expect(versionOfTag('main')).toBeNull();
  });

  it('gives a release candidate the release log of its final version', () => {
    expect(isPrerelease('3.0.0-rc.1')).toBe(true);
    expect(isPrerelease('3.0.0')).toBe(false);
    expect(baseVersion('3.0.0-rc.1')).toBe('3.0.0');
    expect(notesFile('3.0.0-rc.1')).toBe('release-logs/3.0.0.md');
    expect(notesFile('3.0.1')).toBe('release-logs/3.0.1.md');
  });

  it('orders versions by semver precedence', () => {
    const sorted = [
      '3.0.0',
      '2.3.0',
      '3.0.0-rc.10',
      '3.0.0-rc.2',
      '3.0.0-beta.1',
      '10.0.0',
      '3.0.1'
    ];
    sorted.sort(compareVersions);
    expect(sorted).toEqual([
      '2.3.0',
      '3.0.0-beta.1',
      '3.0.0-rc.2',
      '3.0.0-rc.10',
      '3.0.0',
      '3.0.1',
      '10.0.0'
    ]);
    expect(compareVersions('3.0.0', '3.0.0')).toBe(0);
    expect(compareVersions('1.0.0-1', '1.0.0-alpha')).toBeLessThan(0);
    expect(compareVersions('1.0.0-alpha', '1.0.0-alpha.1')).toBeLessThan(0);
    expect(compareVersions('3.0.0-rc.1', '3.0.0')).toBeLessThan(0);
    expect(compareVersions('3.0.0-rc.1', '2.3.0')).toBeGreaterThan(0);
  });

  it('refuses to compare what isVersion refuses', () => {
    for (const value of ['v3.0.0', '3.0.0+build', '3.0', 'dev']) {
      expect(() => compareVersions(value, '3.0.0')).toThrow('not x.y.z versions');
    }
  });

  it('opens the next patch and keeps the lines under line 1', () => {
    expect(nextPatch('2.0.4')).toBe('2.0.5');
    expect(nextPatch('2.9.9')).toBe('2.9.10');
    expect(() => nextPatch('2.0.0-rc.1')).toThrow('--next');
    expect(withWorkingVersion('2.0.4\n\nThe version in development.\n', '2.0.5')).toBe(
      '2.0.5\n\nThe version in development.\n'
    );
    expect(withWorkingVersion('2.0.4', '2.0.5')).toBe('2.0.5\n');
  });
});

describe('tagProblems', () => {
  const facts = (over: Partial<TagFacts> = {}): TagFacts => ({
    tag: 'v3.0.0',
    versions: {
      'package.json': '3.0.0',
      'src-tauri/tauri.conf.json': '3.0.0',
      'src-tauri/Cargo.toml': '3.0.0'
    },
    onMain: true,
    existing: null,
    releases: [final('v2.3.0')],
    latest: found('v2.3.0'),
    ...over
  });

  it('passes a new tag on main whose version every file holds', () => {
    expect(tagProblems(facts())).toEqual([]);
    expect(tagProblems(facts({ releases: [], latest: { kind: 'absent' } }))).toEqual([]);
  });

  it('names each version file that disagrees with the tag', () => {
    const problems = tagProblems(
      facts({ versions: { 'package.json': '3.0.0', 'src-tauri/Cargo.toml': '2.3.0' } })
    );
    expect(problems).toEqual(['src-tauri/Cargo.toml says 2.3.0, not 3.0.0.']);
  });

  it('refuses a tag that is not a release tag, and one off main', () => {
    expect(tagProblems(facts({ tag: 'release-3' }))[0]).toContain('not a release tag');
    expect(tagProblems(facts({ onMain: false }))[0]).toContain('not point at a commit on main');
  });

  it('refuses a published tag, but lets a run replace a stale draft', () => {
    expect(tagProblems(facts({ existing: { draft: false } }))[0]).toContain('published already');
    expect(tagProblems(facts({ existing: { draft: true } }))).toEqual([]);
  });

  it('refuses a version that is not newer than the latest release, or an unknown order', () => {
    expect(tagProblems(facts({ latest: found('v3.0.0') }))[0]).toContain('not newer');
    const failed: Lookup<string> = { kind: 'failed', reason: 'gh: HTTP 502' };
    expect(tagProblems(facts({ latest: failed }))[0]).toContain('could not be read');
  });
});

/** A published final release, a published pre-release and a draft, as the list reads them. */
const final = (tag_name: string): ListedRelease => ({ tag_name, draft: false, prerelease: false });
const pre = (tag_name: string): ListedRelease => ({ tag_name, draft: false, prerelease: true });
const draft = (tag_name: string, prerelease = false): ListedRelease => ({
  tag_name,
  draft: true,
  prerelease
});
const found = (value: string): Lookup<string> => ({ kind: 'found', value });

describe('orderProblems: may this tag be published without moving the updater back?', () => {
  // Each row: the case, the tag, the list, the latest read, and whether it may go ahead.
  const cases: [string, string, ListedRelease[], Lookup<string>, boolean][] = [
    ['no release yet', 'v3.0.0', [draft('v3.0.0')], { kind: 'absent' }, true],
    ['no release yet, a candidate', 'v3.0.0-rc.1', [], { kind: 'absent' }, true],
    [
      'the latest read failed',
      'v3.0.1',
      [final('v3.0.0')],
      { kind: 'failed', reason: 'HTTP 502' },
      false
    ],
    ['older than the latest', 'v2.9.0', [final('v3.0.0')], found('v3.0.0'), false],
    ['equal to the latest', 'v3.0.0', [final('v3.0.0')], found('v3.0.0'), false],
    ['newer than the latest', 'v3.0.1', [final('v3.0.0'), draft('v3.0.1')], found('v3.0.0'), true],
    ['a candidate after its own final', 'v3.0.0-rc.2', [final('v3.0.0')], found('v3.0.0'), false],
    ['a candidate of the next version', 'v3.1.0-rc.1', [final('v3.0.0')], found('v3.0.0'), true],
    [
      'a final after its own candidate',
      'v3.0.0',
      [pre('v3.0.0-rc.1'), final('v2.3.0')],
      found('v2.3.0'),
      true
    ],
    [
      'two in flight: the older one publishes second',
      'v3.0.0',
      [final('v3.0.1'), draft('v3.0.0'), final('v2.3.0')],
      found('v3.0.1'),
      false
    ],
    [
      'two in flight: the newer one publishes second',
      'v3.0.1',
      [final('v3.0.0'), draft('v3.0.1')],
      found('v3.0.0'),
      true
    ],
    [
      'a newer final that is not marked latest still counts',
      'v3.0.0',
      [final('v3.0.1'), final('v2.3.0')],
      found('v2.3.0'),
      false
    ],
    [
      'no latest mark, but a final is published',
      'v3.0.1',
      [final('v3.0.0')],
      { kind: 'absent' },
      false
    ],
    [
      'a newer candidate does not block a final',
      'v3.0.0',
      [pre('v3.1.0-rc.1'), final('v2.3.0')],
      found('v2.3.0'),
      true
    ]
  ];

  it.each(cases)('%s', (_name, tag, releases, latest, allowed) => {
    expect(orderProblems({ tag, releases, latest }).length === 0).toBe(allowed);
  });
});

describe('lookupOf: a gh read as found, absent or failed', () => {
  it('reads exit 0 as found', () => {
    expect(lookupOf({ exitCode: 0, stdout: '{"tag_name":"v3.0.0"}', stderr: '' })).toEqual({
      kind: 'found',
      value: '{"tag_name":"v3.0.0"}'
    });
  });

  it('reads a 404 as absent, by the stderr line or the body gh prints', () => {
    const body = '{"message":"Not Found","status":"404"}';
    expect(lookupOf({ exitCode: 1, stdout: body, stderr: 'gh: Not Found (HTTP 404)\n' })).toEqual({
      kind: 'absent'
    });
    expect(lookupOf({ exitCode: 1, stdout: body, stderr: '' }).kind).toBe('absent');
  });

  it('reads a server error, a rate limit and no network as failed', () => {
    const cases = [
      { exitCode: 1, stdout: '', stderr: 'gh: Server Error (HTTP 502)' },
      { exitCode: 1, stdout: '{"status":"403"}', stderr: 'gh: API rate limit exceeded (HTTP 403)' },
      { exitCode: 1, stdout: '', stderr: 'error connecting to api.github.com' },
      { exitCode: 4, stdout: '', stderr: '' }
    ];
    for (const output of cases) expect(lookupOf(output).kind).toBe('failed');
  });
});

describe('publishFlags', () => {
  it('makes a final release the latest one', () => {
    expect(publishFlags('3.0.0')).toEqual(['--draft=false', '--latest']);
  });

  it('marks a pre-release and never makes it the latest, so the updater never serves it', () => {
    const flags = publishFlags('3.0.0-rc.1');
    expect(flags).toEqual(['--draft=false', '--prerelease', '--latest=false']);
    expect(flags).not.toContain('--latest');
  });
});

describe('the draft-only delete guard', () => {
  const release = (over: Partial<Release> = {}): Release => ({
    id: 1,
    tag_name: 'v3.0.0',
    draft: true,
    prerelease: false,
    body: '',
    html_url: 'https://github.com/Kontsedal/monghoul-public/releases/tag/untagged-1',
    assets: [],
    ...over
  });

  it('offers every draft for the tag and nothing for another tag', () => {
    const other = release({ id: 3, tag_name: 'v2.3.0', draft: false });
    const { drafts, problems } = staleDrafts([release(), release({ id: 2 }), other], 'v3.0.0');
    expect(drafts.map((d) => d.id)).toEqual([1, 2]);
    expect(problems).toEqual([]);
  });

  it('offers nothing to delete when the tag is published', () => {
    const { drafts, problems } = staleDrafts(
      [release(), release({ id: 2, draft: false })],
      'v3.0.0'
    );
    expect(drafts).toEqual([]);
    expect(problems[0]).toContain('published already');
  });

  it('throws before a delete of a published release or of another tag', () => {
    expect(() => assertDeletableDraft(release(), 'v3.0.0')).not.toThrow();
    expect(() => assertDeletableDraft(release({ draft: false }), 'v3.0.0')).toThrow('Refusing');
    expect(() => assertDeletableDraft(release({ tag_name: 'v2.3.0' }), 'v3.0.0')).toThrow(
      'not v3.0.0'
    );
  });
});

describe('sameText', () => {
  it('ignores line endings and the last newline, nothing else', () => {
    expect(sameText('Monghoul 3.0.0\r\n\r\nA summary.', 'Monghoul 3.0.0\n\nA summary.\n')).toBe(
      true
    );
    expect(sameText('See the assets.', 'Monghoul 3.0.0\n')).toBe(false);
  });
});
