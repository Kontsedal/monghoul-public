import { describe, expect, it } from 'bun:test';
import {
  OWNER_LABEL,
  PRIVATE_LABEL,
  PrivateContainers,
  processAlive
} from '@tests/helpers/servers/privateContainers';

/**
 * The live suites' own containers: each carries the label and its owner, `removeAll` removes the
 * recorded IDs only, and `sweepStale` removes only the labelled ones whose owner process has ended
 * on this host, the leftovers of a killed run: never by age alone. Docker is a fake here.
 */

/** A fake Docker; `owners` gives each listed ID its owner label, as Docker's inspect prints it. */
function fakeDocker(owners: Record<string, string> = {}) {
  const calls: string[][] = [];
  let next = 0;
  const run = (args: string[]) => {
    calls.push(args);
    if (args[0] === 'create' || (args[0] === 'network' && args[1] === 'create')) {
      next += 1;
      return `id-${next}`;
    }
    if (args[0] === 'ps' || (args[0] === 'network' && args[1] === 'ls')) {
      return Object.keys(owners)
        .filter((id) => (args[0] === 'ps' ? id.startsWith('c') : id.startsWith('n')))
        .join('\n');
    }
    if (args.includes('--format')) {
      const ids = args.slice(args.indexOf('--format') + 2);
      return ids.map((id) => `${id} ${owners[id]}`).join('\n');
    }
    return '';
  };
  return { run, calls };
}

/** The host and process of the run in these cases. */
const HOST = { host: 'ci-box', pid: 4242, alive: () => true };

describe('PrivateContainers', () => {
  it('labels each container and network, and removes only the IDs it recorded', () => {
    const docker = fakeDocker();
    const containers = new PrivateContainers(docker.run, HOST);
    const network = containers.network('mon08');
    containers.start({ image: 'img', name: 'a', network });
    containers.removeAll();
    const labels = ['--label', PRIVATE_LABEL, '--label', `${OWNER_LABEL}=ci-box:4242`];
    expect(docker.calls[0]).toEqual(['network', 'create', ...labels, network]);
    expect(docker.calls[1]?.slice(0, 9)).toEqual([
      'create',
      '--name',
      `a-${containers.suffix}`,
      '--hostname',
      `a-${containers.suffix}`,
      ...labels
    ]);
    const removed = docker.calls.filter((args) => args.includes('-f') || args[1] === 'rm');
    expect(removed).toEqual([
      ['rm', '-f', 'id-2'],
      ['network', 'rm', 'id-1']
    ]);
  });

  it('sweeps only the ones whose owner process ended on this host, never by age', () => {
    const docker = fakeDocker({
      // A run that was killed: its process is gone.
      c1: 'ci-box:111',
      n1: 'ci-box:111',
      // A paused or long run, however old: its process is there.
      c2: 'ci-box:222',
      n2: 'ci-box:222',
      // Another host's run, this run, an older helper with no owner, a label that is not one.
      c3: 'other-box:111',
      c4: 'ci-box:4242',
      c5: '<no value>',
      c6: 'ci-box:abc'
    });
    const asked: number[] = [];
    const host = {
      ...HOST,
      alive: (pid: number) => {
        asked.push(pid);
        return pid === 222;
      }
    };
    const removed = new PrivateContainers(docker.run, host).sweepStale();
    expect(removed).toEqual(['c1', 'n1']);
    expect([...new Set(asked)].sort()).toEqual([111, 222]);
    expect(docker.calls.find((args) => args[0] === 'ps')).toEqual([
      'ps',
      '-a',
      '-q',
      '--filter',
      `label=${PRIVATE_LABEL}`
    ]);
    expect(docker.calls.find((args) => args[0] === 'inspect')?.slice(0, 3)).toEqual([
      'inspect',
      '--format',
      `{{.Id}} {{index .Config.Labels "${OWNER_LABEL}"}}`
    ]);
  });

  it('a process ID answers alive for this process and not for one that does not exist', () => {
    expect(processAlive(process.pid)).toBe(true);
    expect(processAlive(2 ** 31 - 2)).toBe(false);
  });
});
