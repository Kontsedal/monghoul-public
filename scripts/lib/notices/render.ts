/**
 * The pure half of `scripts/release/third-party-notices.ts`: it picks each package's licence texts and
 * writes `THIRD_PARTY_NOTICES.md`. The collectors in `npmBundle.ts` and `cargoCrates.ts` give it
 * the packages.
 */
import { baseId, chooseLicenses, detectLicense, disallowed } from './licenseExpression';

export interface LicenseFile {
  readonly name: string;
  readonly text: string;
}

export interface Component {
  readonly ecosystem: 'npm' | 'cargo';
  readonly name: string;
  readonly version: string;
  /** The licence expression the package declares. Empty when it declares none. */
  readonly license: string;
  /** Every licence and notice file in the package. */
  readonly files: readonly LicenseFile[];
  /** Where the package ships, for example `sidecar` or `macos-arm64`. Empty means everywhere. */
  readonly usedIn: readonly string[];
}

interface Resolved {
  readonly component: Component;
  readonly chosen: string[];
  readonly texts: LicenseFile[];
  readonly standardText: boolean;
}

/** File names a package uses for licence and notice texts. */
export const LICENSE_FILE =
  /^(licen[cs]e|copying|notice|unlicense|third-?party-?(notices?|licen[cs]es?))([-_.].*)?$/i;
const NOT_A_TEXT = /\.(js|cjs|mjs|ts|json|html|ya?ml)$/i;
const NOTICE_FILE = /^(notice|third-?party)/i;

/** True for a file name that holds a licence or a notice text. */
export function isLicenseFileName(name: string): boolean {
  return LICENSE_FILE.test(name) && !NOT_A_TEXT.test(name);
}

/** LF line ends, no BOM, no trailing spaces, no blank lines at either end. */
export function normalizeText(text: string): string {
  return text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/^\n+|\n+$/g, '');
}

/** Words in a file name that tie the file to one licence, for a text the wording does not name. */
const FILE_HINT: readonly [string, RegExp][] = [
  ['Apache-2.0', /apache/i],
  ['MIT', /mit/i],
  ['BSD-3-Clause', /bsd/i],
  ['Zlib', /zlib/i],
  ['Unlicense', /unlicense/i],
  ['MPL-2.0', /mpl/i]
];

/** The licence a licence file holds, by its wording or else by its name, or null. */
export function licenseOfFile(file: LicenseFile): string | null {
  return detectLicense(file.text) ?? FILE_HINT.find(([, re]) => re.test(file.name))?.[0] ?? null;
}

/**
 * The files that hold the chosen licences, plus every notice file. A licence file that holds
 * another licence is left out, unless no file holds a chosen one.
 */
export function selectFiles(chosen: string[], files: readonly LicenseFile[]): LicenseFile[] {
  const notices = files.filter((f) => NOTICE_FILE.test(f.name));
  const licenses = files.filter((f) => !NOTICE_FILE.test(f.name));
  const bases = new Set(chosen.map(baseId));
  const matching = licenses.filter((f) => {
    const id = licenseOfFile(f);
    return id === null || bases.has(id);
  });
  const picked = matching.some((f) => licenseOfFile(f) !== null) ? matching : licenses;
  return [...picked, ...notices];
}

export function resolveComponent(
  component: Component,
  standardTexts: Readonly<Record<string, string>>
): Resolved {
  const shipped = new Set(
    component.files
      .filter((f) => !NOTICE_FILE.test(f.name))
      .map(licenseOfFile)
      .filter((id): id is string => id !== null)
  );
  const chosen = chooseLicenses(component.license, shipped);
  const texts = selectFiles(chosen, component.files).map((f) => ({
    name: f.name,
    text: normalizeText(f.text)
  }));
  if (texts.some((f) => !NOTICE_FILE.test(f.name)) || chosen.length === 0) {
    return { component, chosen, texts, standardText: false };
  }
  const standard = chosen.map((id) => {
    const text = standardTexts[baseId(id)];
    if (text === undefined) throw new Error(`no standard text for ${id}`);
    return { name: id, text: normalizeText(text) };
  });
  return { component, chosen, texts: [...standard, ...texts], standardText: true };
}

/** The packages the generator cannot ship as they stand, one line each. */
export function problems(
  components: readonly Component[],
  standardTexts: Readonly<Record<string, string>>
): string[] {
  const found: string[] = [];
  for (const c of components) {
    const label = `${c.ecosystem} ${c.name}@${c.version}`;
    try {
      const { chosen } = resolveComponent(c, standardTexts);
      if (chosen.length === 0) found.push(`${label}: declares no licence`);
      const bad = disallowed(chosen);
      if (bad.length > 0) found.push(`${label}: licence ${bad.join(', ')} is not in ALLOWED`);
    } catch (error) {
      found.push(`${label}: ${(error as Error).message}`);
    }
  }
  return found;
}

/** A code fence longer than any run of backticks inside the text. */
export function fenceFor(text: string): string {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  return '`'.repeat(Math.max(3, longest + 1));
}

function byName(a: Component, b: Component): number {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : a.version < b.version ? -1 : 1;
}

function packageLine(r: Resolved): string {
  const c = r.component;
  const notes = [...c.usedIn];
  const declared = c.license.trim();
  if (declared !== r.chosen.join(' AND ')) notes.push(`declared as \`${declared}\``);
  return `- \`${c.name}\` ${c.version}${notes.length > 0 ? ` (${notes.join('; ')})` : ''}`;
}

function renderGroup(resolved: Resolved[]): string[] {
  const bundles = new Map<string, Resolved[]>();
  for (const r of resolved) {
    const key = r.texts.map((t) => t.text).join('\u0000');
    bundles.set(key, [...(bundles.get(key) ?? []), r]);
  }
  const lines: string[] = [];
  for (const members of bundles.values()) {
    lines.push(...members.map(packageLine), '');
    const first = members[0] as Resolved;
    if (first.standardText) {
      lines.push('These packages ship no licence file. This is the standard licence text.', '');
    }
    for (const t of first.texts) {
      if (first.texts.length > 1) lines.push(`\`${t.name}\`:`, '');
      const fence = fenceFor(t.text);
      lines.push(fence, t.text, fence, '');
    }
  }
  return lines;
}

function renderEcosystem(title: string, resolved: Resolved[]): string[] {
  const groups = new Map<string, Resolved[]>();
  for (const r of resolved) {
    const key = r.chosen.join(' AND ');
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const lines = [`## ${title}`, ''];
  for (const key of [...groups.keys()].sort()) {
    const members = (groups.get(key) as Resolved[]).sort((a, b) =>
      byName(a.component, b.component)
    );
    lines.push(`### ${key}`, '', ...renderGroup(members));
  }
  return lines;
}

export interface NoticesInput {
  readonly components: readonly Component[];
  readonly standardTexts: Readonly<Record<string, string>>;
  /** The intro under the title: what the file covers. */
  readonly intro: string;
  /** The hand-written section, appended as it stands. */
  readonly manual: string;
}

function summary(resolved: Resolved[]): string[] {
  const counts = new Map<string, { npm: number; cargo: number }>();
  for (const r of resolved) {
    const key = r.chosen.join(' AND ');
    const row = counts.get(key) ?? { npm: 0, cargo: 0 };
    row[r.component.ecosystem] += 1;
    counts.set(key, row);
  }
  const rows = [...counts.keys()].sort().map((key) => {
    const row = counts.get(key) as { npm: number; cargo: number };
    return `| ${key} | ${row.npm} | ${row.cargo} |`;
  });
  return ['| Licence | npm packages | Rust crates |', '|---|---|---|', ...rows, ''];
}

export function renderNotices(input: NoticesInput): string {
  const resolved = [...input.components]
    .sort(byName)
    .map((c) => resolveComponent(c, input.standardTexts));
  const npm = resolved.filter((r) => r.component.ecosystem === 'npm');
  const cargo = resolved.filter((r) => r.component.ecosystem === 'cargo');
  const lines = [
    '# Third-party notices',
    '',
    normalizeText(input.intro),
    '',
    '## Summary',
    '',
    ...summary(resolved),
    ...renderEcosystem('npm packages', npm),
    ...renderEcosystem('Rust crates', cargo),
    normalizeText(input.manual),
    ''
  ];
  return lines.join('\n');
}

/**
 * The packages whose NOTICE text the root `NOTICE` file does not carry. Apache-2.0 section 4(d)
 * asks a redistributor to carry it. The check looks for the first line of each NOTICE file.
 */
export function missingNotices(
  components: readonly Component[],
  rootNotice: string,
  standardTexts: Readonly<Record<string, string>>
): string[] {
  const root = normalizeText(rootNotice);
  const missing: string[] = [];
  for (const c of components) {
    const r = resolveComponent(c, standardTexts);
    if (!r.chosen.includes('Apache-2.0')) continue;
    for (const t of r.texts) {
      if (!/^notice/i.test(t.name)) continue;
      const first = t.text.split('\n').find((line) => line.trim() !== '');
      if (first !== undefined && !root.includes(first.trim()))
        missing.push(`${c.name}@${c.version}`);
    }
  }
  return missing;
}
