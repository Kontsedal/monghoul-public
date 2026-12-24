import { describe, expect, it } from 'bun:test';
import { compareVersions, parseVersion } from '@shared/releaseVersions';

/**
 * The one semantic-version order of the app and the release scripts. The store backup, the
 * release notes, `releaseDraft.ts` and `release-log-lint.ts` all call it.
 */
describe('compareVersions', () => {
  // The precedence list of semver.org, section 11, then this project's own versions.
  const ascending = [
    '1.0.0-alpha',
    '1.0.0-alpha.1',
    '1.0.0-alpha.beta',
    '1.0.0-beta',
    '1.0.0-beta.2',
    '1.0.0-beta.11',
    '1.0.0-rc.1',
    '1.0.0',
    '1.9.2',
    '1.10.0',
    '1.14.1',
    '2.0.0-rc.1',
    '2.0.0-rc.2',
    '2.0.0-rc.10',
    '2.0.0',
    '2.3.0',
    '3.0.0-rc.1',
    '3.0.0-rc.2',
    '3.0.0',
    '3.0.1',
    '10.0.0'
  ];

  it('orders every pair of the list as the list does', () => {
    for (const [i, a] of ascending.entries()) {
      for (const [j, b] of ascending.entries()) {
        expect([a, b, Math.sign(compareVersions(a, b) ?? Number.NaN)]).toEqual([
          a,
          b,
          Math.sign(i - j)
        ]);
      }
    }
  });

  it.each([
    ['3.0.0-rc.1', '3.0.0', -1],
    ['3.0.0-rc.1', '2.3.0', 1],
    ['3.0.0-rc.9', '3.0.0-rc.10', -1],
    ['1.0.0-1', '1.0.0-alpha', -1],
    ['1.0.0-rc', '1.0.0-rc.1', -1],
    ['1.0.0+build.5', '1.0.0', 0],
    ['v3.0.0', '3.0.0', 0]
  ])('%s against %s is %i', (a, b, sign) => {
    expect(Math.sign(compareVersions(a, b) ?? Number.NaN)).toBe(sign);
  });

  it('cannot order a value that is not a version, and leaves the policy to the caller', () => {
    for (const value of ['dev', 'unknown', '', '3.0', '3.0.0.1', 'nightly']) {
      expect(parseVersion(value)).toBeNull();
      expect(compareVersions(value, '3.0.0')).toBeNull();
    }
  });
});
