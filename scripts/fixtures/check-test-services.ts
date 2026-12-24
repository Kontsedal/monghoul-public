/**
 * Fail loudly when a Docker-backed test service is not listening.
 *
 * Usage:
 *   bun run scripts/fixtures/check-test-services.ts                      # every service in TEST_PORTS
 *   bun run scripts/fixtures/check-test-services.ts MONGODB_PLAIN MONGODB_SCRAM
 *
 * Why this exists, and why CI would be worse without it: the integration suites gate themselves
 * on `describe.skipIf(!(await isServiceUp(port)))` (see the note on `isServiceUp` in
 * `tests/helpers/servers/docker.ts`). That is the right behaviour for a developer who brought up only the
 * two containers they need — a missing service reads as "skipped", not as a red suite.
 *
 * In CI it inverts into a trap. A compose file that half-came-up produces a GREEN run in which
 * most of the suite never executed, and nothing in the output says so. Green-because-skipped is
 * the one failure mode a test gate must not have, so CI asserts the services are actually there
 * before it trusts the result.
 *
 * Exits 0 when every requested service answers, 1 otherwise, and always prints the full table so
 * a failure names the container to look at.
 */
import { isServiceUp, TEST_PORTS } from '../../tests/helpers/servers/docker';

type ServiceName = keyof typeof TEST_PORTS;

const ALL = Object.keys(TEST_PORTS) as ServiceName[];

function parseRequested(argv: string[]): ServiceName[] {
  const named = argv.filter((a) => !a.startsWith('-'));
  if (named.length === 0) return ALL;

  const unknown = named.filter((n) => !(n in TEST_PORTS));
  if (unknown.length > 0) {
    console.error(`Unknown service(s): ${unknown.join(', ')}`);
    console.error(`Known services: ${ALL.join(', ')}`);
    process.exit(2);
  }
  return named as ServiceName[];
}

const requested = parseRequested(process.argv.slice(2));

const results = await Promise.all(
  requested.map(async (name) => ({
    name,
    port: TEST_PORTS[name],
    up: await isServiceUp(TEST_PORTS[name], 2000)
  }))
);

const width = Math.max(...results.map((r) => r.name.length));
for (const { name, port, up } of results) {
  console.log(`${up ? 'up  ' : 'DOWN'}  ${name.padEnd(width)}  :${port}`);
}

const down = results.filter((r) => !r.up);
if (down.length > 0) {
  console.error(
    `\n${down.length} of ${results.length} test service(s) are not listening: ` +
      `${down.map((d) => d.name).join(', ')}.\n` +
      'The suites that need them would SKIP rather than fail, so this run would have been ' +
      'green without testing them. Bring them up with `bun run test:docker:up`.'
  );
  process.exit(1);
}

console.log(`\nAll ${results.length} test service(s) are listening.`);
