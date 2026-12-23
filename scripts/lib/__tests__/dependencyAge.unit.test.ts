import { describe, expect, it } from 'bun:test';
import {
  type AllowEntry,
  ageInDays,
  allowActive,
  judge,
  type LockedVersion,
  newVersions,
  oldEnough,
  parseAllowList,
  parseBunLock,
  parseCargoLock
} from '../dependencyAge';

const BUN_LOCK = `{
  "lockfileVersion": 1,
  "workspaces": {
    "": { "name": "app", "dependencies": { "zod": "^4.0.0" } },
  },
  "patchedDependencies": {
    "left-pad@1.3.0": "patches/left-pad@1.3.0.patch",
  },
  "packages": {
    // a comment, and a string that looks like one: "//"
    "zod": ["zod@4.6.7", "", {}, "sha512-a"],
    "@scope/pkg": ["@scope/pkg@1.2.3-beta.1", "", { "dependencies": { "zod": "^4" } }, "sha512-b"],
    "left-pad": ["left-pad@1.3.0", "", {}, "sha512-c"],
    "nested/zod": ["zod@4.6.7", "", {}, "sha512-a"],
    "app": ["app@workspace:."],
    "from-git": ["from-git@github:owner/repo#abc", {}, "owner-repo-abc"],
    "from-file": ["from-file@file:../local", {}],
    "from-url": ["from-url@https://example.com/x.tgz", {}],
    "private": ["private@1.0.0", "https://npm.example.com/private/-/private-1.0.0.tgz", {}, "sha512-d"],
  },
}
`;

const CARGO_LOCK = `version = 4

[[package]]
name = "app"
version = "0.1.0"
dependencies = [
 "serde",
]

[[package]]
name = "serde"
version = "1.0.230"
source = "registry+https://github.com/rust-lang/crates.io-index"
checksum = "abc"

[[package]]
name = "fork"
version = "0.2.0"
source = "git+https://github.com/owner/fork?rev=abc#abc"

[[package]]
name = "sparse"
version = "0.3.0"
source = "sparse+https://index.crates.io/"
`;

const npm = (name: string, version: string): LockedVersion => ({ ecosystem: 'npm', name, version });
const day = (iso: string) => new Date(`${iso}T00:00:00Z`);

describe('parseBunLock', () => {
  const parsed = parseBunLock(BUN_LOCK);

  it('reads each registry version once, scoped and pre-release names included', () => {
    expect(parsed.versions).toEqual([
      npm('zod', '4.6.7'),
      npm('@scope/pkg', '1.2.3-beta.1'),
      npm('left-pad', '1.3.0')
    ]);
  });

  it('skips workspace, git, path, tarball and other-registry entries, and says which', () => {
    expect(parsed.skipped.map((s) => [s.entry, s.reason])).toEqual([
      ['app@workspace:.', 'workspace'],
      ['from-git@github:owner/repo#abc', 'git'],
      ['from-file@file:../local', 'path'],
      ['from-url@https://example.com/x.tgz', 'tarball'],
      ['private@1.0.0', 'other registry']
    ]);
  });
});

describe('parseCargoLock', () => {
  const parsed = parseCargoLock(CARGO_LOCK);

  it('reads the crates.io versions, from the git index and the sparse index', () => {
    expect(parsed.versions).toEqual([
      { ecosystem: 'crates', name: 'serde', version: '1.0.230' },
      { ecosystem: 'crates', name: 'sparse', version: '0.3.0' }
    ]);
  });

  it('skips the workspace crate and the git crate', () => {
    expect(parsed.skipped.map((s) => [s.entry, s.reason])).toEqual([
      ['app@0.1.0', 'path'],
      ['fork@0.2.0', 'git']
    ]);
  });
});

describe('newVersions', () => {
  it('keeps only the versions the base does not hold', () => {
    const base = [npm('zod', '4.6.7'), npm('left-pad', '1.3.0')];
    const current = [npm('zod', '4.6.8'), npm('left-pad', '1.3.0')];
    expect(newVersions(current, base)).toEqual([npm('zod', '4.6.8')]);
  });

  it('keeps every version when there is no base', () => {
    const current = [npm('zod', '4.6.7')];
    expect(newVersions(current, null)).toEqual(current);
  });
});

describe('the age rule, with the clock passed in', () => {
  const now = new Date('2026-12-19T12:00:00Z');

  it('fails a version published 6 days ago', () => {
    const published = new Date('2026-12-13T12:00:00Z');
    expect(ageInDays(published, now)).toBe(6);
    expect(oldEnough(published, now, 7)).toBe(false);
    expect(judge(npm('zod', '4.7.0'), published, [], now, 7).kind).toBe('too young');
  });

  it('passes a version published 7 days ago', () => {
    const published = new Date('2026-12-12T12:00:00Z');
    expect(ageInDays(published, now)).toBe(7);
    expect(oldEnough(published, now, 7)).toBe(true);
    expect(judge(npm('zod', '4.7.0'), published, [], now, 7).kind).toBe('ok');
  });

  it('fails one second short of 7 days', () => {
    expect(oldEnough(new Date('2026-12-12T12:00:01Z'), now, 7)).toBe(false);
  });

  it('never passes a version whose date could not be read', () => {
    const verdict = judge(npm('zod', '4.7.0'), { error: 'HTTP 503' }, [], now, 7);
    expect(verdict).toEqual({ kind: 'unknown', version: npm('zod', '4.7.0'), error: 'HTTP 503' });
  });
});

describe('the allow-list', () => {
  const entry: AllowEntry = {
    name: 'zod',
    version: '4.7.0',
    reason: 'a fix we need',
    until: '2026-12-20'
  };

  it('allows the named version through its until day, and not after', () => {
    expect(allowActive(entry, new Date('2026-12-20T23:59:59Z'))).toBe(true);
    expect(allowActive(entry, new Date('2026-12-21T00:00:00Z'))).toBe(false);
    const young = new Date('2026-12-19T00:00:00Z');
    expect(judge(npm('zod', '4.7.0'), young, [entry], day('2026-12-20'), 7).kind).toBe('allowed');
    expect(judge(npm('zod', '4.7.0'), young, [entry], day('2026-12-21'), 7).kind).toBe('too young');
  });

  it('allows only the exact version it names', () => {
    const young = new Date('2026-12-19T00:00:00Z');
    expect(judge(npm('zod', '4.7.1'), young, [entry], day('2026-12-20'), 7).kind).toBe('too young');
  });

  it('refuses an entry with no reason or with a date that does not parse', () => {
    expect(() => parseAllowList('[{"name":"zod","version":"1.0.0","until":"2026-12-20"}]')).toThrow(
      '"reason" is required'
    );
    expect(() =>
      parseAllowList('[{"name":"zod","version":"1.0.0","reason":"x","until":"soon"}]')
    ).toThrow('"until" must be a date');
    expect(() => parseAllowList('{}')).toThrow('must be a JSON array');
  });

  it('reads a valid list', () => {
    expect(parseAllowList(JSON.stringify([entry]))).toEqual([entry]);
  });
});
