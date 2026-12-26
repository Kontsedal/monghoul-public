/**
 * The `PKGBUILD` of a final release, for `makepkg` on Arch Linux. `release-assemble.ts` writes it
 * from `packaging/arch/PKGBUILD`, and `verifyRelease` checks that it names the release's own deb.
 */

/** The deb a `PKGBUILD` repackages: its version and its SHA-256. */
export interface ArchDeb {
  version: string;
  sha256: string;
}

const FIELDS = {
  version: /^pkgver=(.*)$/gm,
  release: /^pkgrel=(.*)$/gm,
  sha256: /^sha256sums=\('([^']*)'\)$/gm
};

/** The template with the version and the hash of `deb`. Throws when a field is not there once. */
export function archPkgbuild(template: string, deb: ArchDeb): string {
  const set = (text: string, field: RegExp, line: string) => {
    const found = [...text.matchAll(field)].length;
    if (found !== 1) throw new Error(`The PKGBUILD has ${found} lines like ${line}, not one.`);
    return text.replace(field, () => line);
  };
  let text = set(template, FIELDS.version, `pkgver=${deb.version}`);
  text = set(text, FIELDS.release, 'pkgrel=1');
  return set(text, FIELDS.sha256, `sha256sums=('${deb.sha256}')`);
}

/** What stops `makepkg` from building `deb` with this `PKGBUILD`. */
export function archPkgbuildProblems(text: string, deb: ArchDeb): string[] {
  const only = (field: RegExp) => {
    const values = [...text.matchAll(field)].map((match) => match[1]);
    return values.length === 1 ? values[0] : undefined;
  };
  const problems: string[] = [];
  const version = only(FIELDS.version);
  if (version !== deb.version) problems.push(`PKGBUILD names ${version}, not ${deb.version}.`);
  if (only(FIELDS.sha256) !== deb.sha256) {
    problems.push('PKGBUILD does not hold the SHA-256 of the deb, so makepkg would refuse it.');
  }
  return problems;
}
