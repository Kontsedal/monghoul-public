/**
 * Writes `THIRD_PARTY_NOTICES.md`: the licence texts of every npm package and Rust crate that
 * ships in the app, then the hand-written section in `third-party-notices.manual.md`.
 *
 * Usage:
 *   bun run notices             # write the file
 *   bun run notices -- --check  # exit 1 when the committed file is stale
 *
 * The npm list comes from the real sidecar and renderer bundles (`lib/notices/npmBundle.ts`). The
 * crate list comes from `cargo metadata` for each release target (`lib/notices/cargoCrates.ts`),
 * so it needs `cargo` and network access the first time. The run fails when a package declares
 * no licence, when its licence is not in `ALLOWED` (`lib/notices/licenseExpression.ts`), or when
 * the root `NOTICE` file does not carry an Apache-2.0 package's NOTICE text.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { CARGO_TARGETS, shippedCrates } from '../lib/notices/cargoCrates';
import { npmComponent, shippedPackageDirs } from '../lib/notices/npmBundle';
import { type Component, missingNotices, problems, renderNotices } from '../lib/notices/render';

const ROOT = resolve(import.meta.dir, '..', '..');
const OUT = join(ROOT, 'THIRD_PARTY_NOTICES.md');
const MANUAL = join(ROOT, 'scripts/release/third-party-notices.manual.md');
const STANDARD_TEXTS = join(ROOT, 'scripts/lib/notices/licenses');

const INTRO = `Monghoul includes the open source software listed below. \`bun run notices\` writes this
file, so do not edit it by hand. It covers:

- the npm packages in the sidecar bundle and the renderer bundle,
- the Rust crates linked into the desktop shell on ${Object.values(CARGO_TARGETS).join(', ')},
- the other parts at the end of the file, which are written by hand.

Each package is listed under the licence the app takes it under. When a package offers a choice,
its line shows the licence it declares.`;

function loadStandardTexts(): Record<string, string> {
  const texts: Record<string, string> = {};
  for (const name of readdirSync(STANDARD_TEXTS).sort()) {
    texts[basename(name, '.txt')] = readFileSync(join(STANDARD_TEXTS, name), 'utf8');
  }
  return texts;
}

async function npmComponents(): Promise<Component[]> {
  const byKey = new Map<string, Component>();
  for (const [dir, bundles] of await shippedPackageDirs(ROOT)) {
    const component = npmComponent(ROOT, dir, bundles);
    const key = `${component.name}@${component.version}`;
    const known = byKey.get(key);
    const usedIn = [...new Set([...(known?.usedIn ?? []), ...component.usedIn])].sort();
    byKey.set(key, { ...component, usedIn });
  }
  return [...byKey.values()];
}

async function main(): Promise<void> {
  const check = process.argv.includes('--check');
  process.chdir(ROOT);
  const components = [
    ...(await npmComponents()),
    ...(await shippedCrates(join(ROOT, 'src-tauri')))
  ];
  const standardTexts = loadStandardTexts();

  const found = problems(components, standardTexts);
  if (found.length === 0) {
    const notice = readFileSync(join(ROOT, 'NOTICE'), 'utf8');
    for (const name of missingNotices(components, notice, standardTexts)) {
      found.push(`${name}: the root NOTICE file does not carry its NOTICE text`);
    }
  }
  if (found.length > 0) {
    console.error(`third-party-notices: ${found.length} problem(s):`);
    for (const line of found) console.error(`  ${line}`);
    process.exit(1);
  }

  const text = renderNotices({
    components,
    standardTexts,
    intro: INTRO,
    manual: readFileSync(MANUAL, 'utf8')
  });
  if (check) {
    const current = existsSync(OUT) ? readFileSync(OUT, 'utf8') : '';
    if (current !== text) {
      console.error(
        'THIRD_PARTY_NOTICES.md is stale. Run `bun run notices` and commit the result.'
      );
      process.exit(1);
    }
    console.log(`THIRD_PARTY_NOTICES.md is current (${components.length} packages).`);
    return;
  }
  writeFileSync(OUT, text);
  console.log(`Wrote THIRD_PARTY_NOTICES.md (${components.length} packages).`);
}

await main();
