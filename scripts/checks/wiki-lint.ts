/**
 * The wiki's tooling. `.wiki/AGENTS.md` is the schema these modes check.
 *
 *   bun run wiki:lint                  the audit: blocking findings fail, advisory ones print
 *   bun run wiki:lint --strict         advisory findings fail too (for the maintainer)
 *   bun run wiki:lint --drift          the audit, with the changed files of each drifted page
 *   bun run wiki:for -- <path>…        the pages whose covers hold a source file or folder
 *   bun run wiki:inbound -- <page>…    the router, maps and pages that link to a page
 *   bun run wiki:stamp -- <page>…      record a check: cover hashes and last_verified
 *   bun run wiki:stamp -- --clear-unknown   drop stamps that name no blob (after a new history)
 *   bun run wiki:style                 prose health, opt-in
 *
 * The audit runs in about a second and needs no dependency. Each check is in
 * `scripts/lib/wiki/wikiAudit.ts`, and `scripts/lib/wiki/__tests__/wikiLint.unit.test.ts` holds a fixture for each.
 */
import { audit } from '../lib/wiki/wikiAudit';
import { clearUnknownStamps, runFor, runStamp } from '../lib/wiki/wikiCovers';
import { runInbound } from '../lib/wiki/wikiMaps';
import { wikiContext } from '../lib/wiki/wikiPages';
import { report } from '../lib/wiki/wikiReport';
import { runStyle } from '../lib/wiki/wikiStyle';

const argv = process.argv.slice(2);
const rest = argv.filter((a) => !a.startsWith('--'));
const ctx = wikiContext();

function main(): number {
  if (argv.includes('--for')) return runFor(ctx, rest);
  if (argv.includes('--inbound')) return runInbound(ctx, rest);
  if (argv.includes('--stamp')) {
    return argv.includes('--clear-unknown') ? clearUnknownStamps(ctx) : runStamp(ctx, rest);
  }
  if (argv.includes('--style')) return runStyle(ctx, argv);
  return report(audit(ctx), argv);
}

process.exit(main());
