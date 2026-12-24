/**
 * `platform/releaseNotes.ts`: which release notes the first launch after an update shows.
 *
 * Every rule there is about when to record the running version, and each one fails silently:
 * record too early and the notes are never shown, record too late and they show on every launch.
 */
import {
  compareVersions,
  composeReleaseNote,
  MAX_RELEASES_SHOWN,
  type PostUpdateDeps,
  type ReleaseNote,
  releasesBetween,
  showPostUpdateNotes
} from '@renderer/platform/releaseNotes';
import { describe, expect, it, vi } from 'vitest';

type FetchLike = PostUpdateDeps['listReleases'];

const rel = (
  version: string,
  body: string | null = `Monghoul ${version}\n\nNotes of ${version}.`
) => ({
  version,
  body
});

describe('compareVersions', () => {
  it.each([
    ['1.10.0', '1.9.2', 1],
    ['1.9.2', '1.10.0', -1],
    ['2.0.0', '2.0.0', 0],
    ['2.0.0', '2.0.0-rc.1', 1],
    ['2.0.0-rc.2', '2.0.0-rc.1', 1],
    ['2.0.0-rc.10', '2.0.0-rc.9', 1],
    ['2.0.0-rc.1', '1.14.1', 1],
    ['2.0.0-beta.1', '2.0.0-alpha.3', 1],
    ['2.0.0-rc', '2.0.0-rc.1', -1],
    ['v1.2.3', '1.2.3', 0]
  ])('%s against %s is %i', (a, b, sign) => {
    expect(Math.sign(compareVersions(a, b) ?? Number.NaN)).toBe(sign);
  });

  it('cannot order a string that is not a version', () => {
    expect(compareVersions('nightly', '1.0.0')).toBeNull();
  });
});

describe('releasesBetween', () => {
  const list = ['2.0.1', '2.0.0', '2.0.0-rc.2', '2.0.0-rc.1', '1.14.1', '1.14.0', '1.13.0'].map(
    (v) => rel(v)
  );
  const versions = (from: string, to: string) =>
    releasesBetween(list, from, to).map((r) => r.version);

  it('takes the releases after the old version, up to the running one, newest first', () => {
    expect(versions('1.13.0', '1.14.1')).toEqual(['1.14.1', '1.14.0']);
  });

  it('takes one release for an update by one version', () => {
    expect(versions('1.14.0', '1.14.1')).toEqual(['1.14.1']);
  });

  it('leaves out a release newer than the running one', () => {
    expect(versions('1.14.1', '2.0.0')).toEqual(['2.0.0']);
  });

  it('leaves out the candidates when their final release is in the range', () => {
    expect(versions('1.14.0', '2.0.1')).toEqual(['2.0.1', '2.0.0', '1.14.1']);
  });

  it('keeps each candidate for an update from one candidate to the next', () => {
    expect(versions('2.0.0-rc.1', '2.0.0-rc.2')).toEqual(['2.0.0-rc.2']);
    expect(versions('1.14.1', '2.0.0-rc.2')).toEqual(['2.0.0-rc.2', '2.0.0-rc.1']);
  });

  it('takes the final release on an update from its candidate', () => {
    expect(versions('2.0.0-rc.2', '2.0.0')).toEqual(['2.0.0']);
  });

  it('sorts by version, not by the order GitHub lists them in', () => {
    const shuffled = [rel('1.14.0'), rel('1.14.1'), rel('1.13.0')];
    expect(releasesBetween(shuffled, '1.12.0', '1.14.1').map((r) => r.version)).toEqual([
      '1.14.1',
      '1.14.0',
      '1.13.0'
    ]);
  });

  it('skips a tag that is not a version, and a repeated one', () => {
    const odd = [rel('nightly'), rel('1.14.1'), rel('1.14.1')];
    expect(releasesBetween(odd, '1.14.0', '1.14.1').map((r) => r.version)).toEqual(['1.14.1']);
  });
});

describe('composeReleaseNote', () => {
  it('keeps one release as it is, which is what the app always showed', () => {
    const note = composeReleaseNote(
      [rel('1.14.1', 'Monghoul 1.14.1\n\nBody.')],
      '1.14.0',
      '1.14.1'
    );
    expect(note).toEqual({
      title: 'Release Notes v1.14.1',
      sourceLabel: 'Changelog v1.14.1',
      content: 'Monghoul 1.14.1\n\nBody.'
    });
  });

  it('gives each of several releases a heading, under a line that names the update', () => {
    const note = composeReleaseNote([rel('1.14.1'), rel('1.14.0')], '1.13.0', '1.14.1');
    expect(note?.title).toBe('Release Notes v1.13.0 to v1.14.1');
    const content = note?.content ?? '';
    expect(content).toContain('You updated from v1.13.0 to v1.14.1.');
    expect(content).toContain('the 2 releases in between, newest first');
    expect(content.indexOf('# v1.14.1')).toBeLessThan(content.indexOf('# v1.14.0'));
    // The heading names the version, so the body's own title line is dropped.
    expect(content).not.toContain('Monghoul 1.14.0');
    expect(content).toContain('Notes of 1.14.0.');
  });

  it('leaves out a release with no body', () => {
    const note = composeReleaseNote([rel('1.14.1', null), rel('1.14.0', '  ')], '1.13.0', '1.14.1');
    expect(note).toBeNull();
    const one = composeReleaseNote(
      [rel('1.14.1', 'Only this.'), rel('1.14.0', null)],
      '1.13.0',
      '1.14.1'
    );
    expect(one?.content).toBe('Only this.');
  });

  it('links to the release page for the releases past the cap', () => {
    const many = Array.from({ length: MAX_RELEASES_SHOWN + 3 }, (_, i) => rel(`1.0.${100 - i}`));
    const content = composeReleaseNote(many, '0.9.0', '1.0.100')?.content ?? '';
    expect(content.match(/^# v/gm)).toHaveLength(MAX_RELEASES_SHOWN);
    expect(content).toContain('3 earlier releases are not shown here.');
    expect(content).toContain('https://github.com/Kontsedal/monghoul-public/releases');
  });
});

/**
 * The sidecar's `system.releasesSince`: the published releases, drafts left out, or `null` when
 * the read failed. The paging and the GitHub shape are the sidecar's, tested in
 * `src/sidecar/system/__tests__/releaseNotes.unit.test.ts`.
 */
function github(tags: { tag: string; body?: string | null; draft?: boolean }[], fail = false) {
  const calls: string[] = [];
  const fetchFn = vi.fn(async (from: string) => {
    calls.push(from);
    if (fail) return null;
    return tags
      .filter((t) => !t.draft)
      .map((t) => ({
        version: t.tag,
        body: t.body === undefined ? `Monghoul ${t.tag}\n\nNotes of ${t.tag}.` : t.body
      }));
  });
  return { fetchFn: fetchFn as unknown as FetchLike, calls };
}

function world(over: { current?: string; lastSeen?: string | null; fetchFn?: FetchLike } = {}) {
  const recorded: string[] = [];
  const opened: ReleaseNote[] = [];
  const deps: PostUpdateDeps = {
    getVersion: async () => over.current ?? '2.0.0',
    readLastSeen: async () => (over.lastSeen === undefined ? '1.14.0' : over.lastSeen),
    recordSeen: async (version) => {
      recorded.push(version);
    },
    listReleases:
      over.fetchFn ??
      github([{ tag: '2.0.0' }, { tag: '2.0.0-rc.1' }, { tag: '1.14.1' }, { tag: '1.14.0' }])
        .fetchFn,
    open: async (note) => {
      opened.push(note);
    }
  };
  return { deps, recorded, opened };
}

describe('showPostUpdateNotes', () => {
  it('opens every release since the old version, then records the running one', async () => {
    const { deps, recorded, opened } = world();

    await showPostUpdateNotes(deps);

    expect(opened).toHaveLength(1);
    expect(opened[0]?.title).toBe('Release Notes v1.14.0 to v2.0.0');
    expect(opened[0]?.content).toContain('# v2.0.0');
    expect(opened[0]?.content).toContain('# v1.14.1');
    expect(opened[0]?.content).not.toContain('# v2.0.0-rc.1');
    expect(recorded).toEqual(['2.0.0']);
  });

  it('shows nothing and records the version on a first install', async () => {
    const { fetchFn, calls } = github([{ tag: '2.0.0' }]);
    const { deps, recorded, opened } = world({ lastSeen: null, fetchFn });

    await showPostUpdateNotes(deps);

    expect(opened).toEqual([]);
    expect(calls).toEqual([]);
    expect(recorded).toEqual(['2.0.0']);
  });

  it('does nothing on a normal launch, and does not touch the network', async () => {
    const { fetchFn, calls } = github([{ tag: '2.0.0' }]);
    const { deps, recorded, opened } = world({ lastSeen: '2.0.0', fetchFn });

    await showPostUpdateNotes(deps);

    expect([opened, calls, recorded]).toEqual([[], [], []]);
  });

  it('shows nothing after a downgrade and keeps the newer record', async () => {
    const { fetchFn, calls } = github([{ tag: '2.0.1' }, { tag: '2.0.0' }]);
    const { deps, recorded, opened } = world({ current: '2.0.0', lastSeen: '2.0.1', fetchFn });

    await showPostUpdateNotes(deps);

    expect([opened, calls, recorded]).toEqual([[], [], []]);
  });

  it('records nothing when the fetch fails, so the next launch tries again', async () => {
    const { fetchFn } = github([{ tag: '2.0.0' }], true);
    const { deps, recorded, opened } = world({ fetchFn });

    await showPostUpdateNotes(deps);

    expect([opened, recorded]).toEqual([[], []]);
  });

  it('records nothing with no network', async () => {
    const fetchFn = (async () => {
      throw new Error('getaddrinfo ENOTFOUND api.github.com');
    }) as unknown as FetchLike;
    const { deps, recorded, opened } = world({ fetchFn });

    await showPostUpdateNotes(deps);

    expect([opened, recorded]).toEqual([[], []]);
  });

  it('records nothing while the running version is not published yet', async () => {
    const { fetchFn } = github([{ tag: '1.14.1' }, { tag: '1.14.0' }]);
    const { deps, recorded, opened } = world({ fetchFn });

    await showPostUpdateNotes(deps);

    expect([opened, recorded]).toEqual([[], []]);
  });

  it('records nothing when the note did not open', async () => {
    const { deps, recorded } = world();
    deps.open = async () => {
      throw new Error('sidecar gone');
    };

    await showPostUpdateNotes(deps);

    expect(recorded).toEqual([]);
  });

  it('records the version when the releases have no notes to show', async () => {
    const { fetchFn } = github([{ tag: '2.0.0', body: null }, { tag: '1.14.0' }]);
    const { deps, recorded, opened } = world({ fetchFn });

    await showPostUpdateNotes(deps);

    expect(opened).toEqual([]);
    expect(recorded).toEqual(['2.0.0']);
  });

  it('records a running version over a record it cannot read', async () => {
    const { deps, recorded, opened } = world({ lastSeen: 'dev' });

    await showPostUpdateNotes(deps);

    expect(opened).toEqual([]);
    expect(recorded).toEqual(['2.0.0']);
  });

  it('stays silent when the sidecar is not up yet', async () => {
    const { deps, recorded, opened } = world();
    deps.readLastSeen = async () => {
      throw new Error('Bridge not initialized');
    };

    await expect(showPostUpdateNotes(deps)).resolves.toBeUndefined();
    expect([opened, recorded]).toEqual([[], []]);
  });
});
