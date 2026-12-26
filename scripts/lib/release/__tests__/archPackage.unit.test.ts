import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from '../../workflowScripts';
import { archPkgbuild, archPkgbuildProblems } from '../archPackage';

const TEMPLATE = readFileSync(join(REPO_ROOT, 'packaging/arch/PKGBUILD'), 'utf8');
const DEB = { version: '9.8.7', sha256: 'ab'.repeat(32) };

describe('archPkgbuild', () => {
  it('writes the version and the hash into the real template, and changes nothing else', () => {
    const before = TEMPLATE.split('\n');
    const text = archPkgbuild(TEMPLATE.replace('pkgrel=1', 'pkgrel=3'), DEB);
    const changed = text.split('\n').filter((line, i) => line !== before[i]);

    expect(changed).toEqual(['pkgver=9.8.7', `sha256sums=('${DEB.sha256}')`]);
    expect(text).toContain('\npkgrel=1\n');
    expect(archPkgbuildProblems(text, DEB)).toEqual([]);
  });

  it('refuses a template with a field missing or there twice', () => {
    expect(() => archPkgbuild(TEMPLATE.replace(/^pkgver=/m, 'ver='), DEB)).toThrow('has 0 lines');
    expect(() => archPkgbuild(`${TEMPLATE}\npkgrel=2\n`, DEB)).toThrow('has 2 lines');
  });
});

describe('archPkgbuildProblems', () => {
  it('names another version and another hash', () => {
    const text = archPkgbuild(TEMPLATE, DEB);
    expect(archPkgbuildProblems(text, { ...DEB, version: '9.8.8' })).toEqual([
      'PKGBUILD names 9.8.7, not 9.8.8.'
    ]);
    expect(archPkgbuildProblems(text, { ...DEB, sha256: 'cd'.repeat(32) })[0]).toContain('SHA-256');
  });
});
