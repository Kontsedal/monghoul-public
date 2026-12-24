/**
 * The text `bun run wiki:lint` prints for an audit, and its exit code. Details come first and the
 * summary last, so the end of the output is the part a reader sees.
 */
import { type AuditResult, DECAY_DAYS, type Finding } from './wikiAudit';

/** The advisory rules whose findings print one line each. The others print a count. */
const LISTED = new Set([
  'decay',
  'large-page',
  'journal',
  'unknown-hash',
  'range-past-end',
  'long-map-line'
]);

export function report(result: AuditResult, argv: string[]): number {
  const strict = argv.includes('--strict');
  const byRule = new Map<string, Finding[]>();
  for (const f of result.advisory) byRule.set(f.rule, [...(byRule.get(f.rule) ?? []), f]);

  if (result.drifted.length > 0) {
    console.log('\nadvisory: pages whose covered files changed after the stamp');
    for (const d of result.drifted) {
      console.log(`  ${String(d.changed.length).padStart(3)} of ${d.stamped}  ${d.page}`);
      if (argv.includes('--drift')) for (const path of d.changed) console.log(`           ${path}`);
    }
    console.log('  Check the page against the code, then `bun run wiki:stamp -- <page>`.');
  }
  for (const [rule, findings] of byRule) {
    if (!LISTED.has(rule) && !strict) continue;
    if (rule === 'drift') continue;
    console.log(`\nadvisory: ${rule}`);
    for (const f of findings) console.log(`  ${f.page}: ${f.message}`);
  }
  if (result.blocking.length > 0) {
    console.log('\nblocking:');
    for (const f of result.blocking) console.log(`  ${f.page}: ${f.message}`);
  }

  const count = (rule: string) => byRule.get(rule)?.length ?? 0;
  const unstampedPages = new Set(byRule.get('unstamped')?.map((f) => f.page)).size;
  const types = [...result.types]
    .sort((a, b) => b[1] - a[1])
    .map(([type, n]) => `${type} ${n}`)
    .join(', ');
  const largest = result.largest
    .map((l) => `${l.page} ${Math.round(l.bytes / 1024)} KB`)
    .join(', ');
  console.log(`\nwiki-lint: ${result.pages} pages in ${result.maps} maps (${types})`);
  console.log(
    `  drifted ${result.drifted.length} · decayed ${count('decay')} (over ${DECAY_DAYS} days) · ` +
      `unstamped covers ${count('unstamped')} on ${unstampedPages} pages · ` +
      `no inbound link ${count('no-inbound')} · over 40 KB ${count('large-page')}`
  );
  console.log(`  largest: ${largest}`);
  if (result.shallow) console.log('  shallow clone: a stamp that names no blob is advisory here');
  const failed = result.blocking.length > 0 || (strict && result.advisory.length > 0);
  console.log(
    `  ${result.blocking.length} blocking, ${result.advisory.length} advisory` +
      (strict ? ' (--strict: advisory findings fail)' : '') +
      (failed ? '' : ': clean')
  );
  return failed ? 1 : 0;
}
