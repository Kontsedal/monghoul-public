import { createSaveLanes, type LaneWriters } from '@renderer/workspace/providers/saveLanes';
import type { SetCodeResult } from '@shared/types';
import { describe, expect, it } from 'vitest';

/**
 * The save lanes. A fake sidecar keeps one tab's code and its revision, answers each write when the
 * test lets it, and records what it was sent.
 */
function fakeSidecar(start = { code: 'v0', revision: 0 }) {
  const stored = { ...start };
  const sent: { code: string; expectedRevision: number }[] = [];
  const held: (() => void)[] = [];
  let failNext: Error | null = null;
  let hold = false;
  const writers: LaneWriters = {
    setCode: ({ code, expectedRevision }) => {
      sent.push({ code, expectedRevision });
      const answer = (): SetCodeResult => {
        if (failNext) {
          const error = failNext;
          failNext = null;
          throw error;
        }
        if (expectedRevision !== stored.revision) {
          return { status: 'conflict', revision: stored.revision, code: stored.code };
        }
        stored.code = code;
        stored.revision += 1;
        return { status: 'saved', revision: stored.revision };
      };
      if (!hold) return Promise.resolve().then(answer);
      return new Promise((resolve, reject) =>
        held.push(() => {
          try {
            resolve(answer());
          } catch (error) {
            reject(error);
          }
        })
      );
    },
    setContent: async () => undefined,
    setRequest: async () => ({ status: 'saved' as const, requestRevision: 1 }),
    setBuilderState: async () => undefined
  };
  return {
    writers,
    stored,
    sent,
    hold: (on: boolean) => {
      hold = on;
    },
    release: () => held.shift()?.(),
    failNext: (error: Error) => {
      failNext = error;
    },
    /** Another window saves over the current revision. */
    otherWindowSaves: (code: string) => {
      stored.code = code;
      stored.revision += 1;
    }
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the code lane', () => {
  it('sends one snapshot at a time and coalesces the ones typed meanwhile', async () => {
    const sidecar = fakeSidecar();
    const lanes = createSaveLanes(sidecar.writers);
    sidecar.hold(true);
    lanes.submitCode('t', 'a');
    lanes.submitCode('t', 'ab');
    lanes.submitCode('t', 'abc');
    await tick();
    expect(sidecar.sent).toEqual([{ code: 'a', expectedRevision: 0 }]);
    expect(lanes.codeStatus('t').value).toBe('saving');

    sidecar.release();
    await tick();
    // The sent snapshot never changed; the two typed meanwhile became the latest one.
    expect(sidecar.sent).toEqual([
      { code: 'a', expectedRevision: 0 },
      { code: 'abc', expectedRevision: 1 }
    ]);
    sidecar.release();
    await lanes.flush('t');
    expect([sidecar.stored, lanes.codeStatus('t').value]).toEqual([
      { code: 'abc', revision: 2 },
      'idle'
    ]);
  });

  it('a flush waits for the latest text, and resolves at once when nothing is held', async () => {
    const sidecar = fakeSidecar();
    const lanes = createSaveLanes(sidecar.writers);
    await lanes.flush('never-edited');
    lanes.submitCode('t', 'new');
    await lanes.flush('t');
    expect(sidecar.stored.code).toBe('new');
  });

  it('a failed save fails the flush, keeps the text and its message, and the next flush tries again', async () => {
    const sidecar = fakeSidecar();
    const lanes = createSaveLanes(sidecar.writers);
    sidecar.failNext(new Error('disk full'));
    lanes.submitCode('t', 'kept');
    await expect(lanes.flush('t')).rejects.toThrow('The query could not be saved');
    expect([lanes.codeStatus('t').value, lanes.codeFailure('t').value]).toEqual([
      'failed',
      'disk full'
    ]);
    expect(sidecar.stored.code).toBe('v0');

    await lanes.flush('t');
    expect([
      sidecar.stored.code,
      lanes.codeStatus('t').value,
      lanes.codeFailure('t').value
    ]).toEqual(['kept', 'idle', null]);
  });

  it('a conflict stops the lane and holds the newest local text until a choice', async () => {
    const sidecar = fakeSidecar();
    const lanes = createSaveLanes(sidecar.writers);
    sidecar.otherWindowSaves('theirs');
    lanes.submitCode('t', 'mine');
    await expect(lanes.flush('t')).rejects.toThrow(
      'The query was saved from elsewhere while you edited it'
    );
    expect(lanes.codeConflict('t').value).toEqual({ revision: 1, code: 'theirs' });

    // Typing on while the choice waits sends nothing; the newest text is what "Use mine" saves.
    lanes.submitCode('t', 'mine, edited');
    await tick();
    expect(sidecar.sent).toHaveLength(1);

    expect(lanes.resolveConflict('t', 'mine')).toBeNull();
    await lanes.flush('t');
    expect([sidecar.stored, lanes.codeConflict('t').value]).toEqual([
      { code: 'mine, edited', revision: 2 },
      null
    ]);
  });

  it('"Use theirs" drops the local text and answers the stored one; the next edit saves over it', async () => {
    const sidecar = fakeSidecar();
    const lanes = createSaveLanes(sidecar.writers);
    sidecar.otherWindowSaves('theirs');
    lanes.submitCode('t', 'mine');
    await lanes.flush('t').catch(() => undefined);

    expect(lanes.resolveConflict('t', 'theirs')).toBe('theirs');
    await lanes.flush('t');
    expect(sidecar.stored).toEqual({ code: 'theirs', revision: 1 });
    lanes.submitCode('t', 'theirs, edited');
    await lanes.flush('t');
    expect(sidecar.stored).toEqual({ code: 'theirs, edited', revision: 2 });
  });

  it('a newer stored revision moves the base only while the lane holds nothing', async () => {
    const sidecar = fakeSidecar();
    const lanes = createSaveLanes(sidecar.writers);
    // An assistant wrote the code; the record arrives with revision 1 and the lane is empty.
    sidecar.otherWindowSaves('from the assistant');
    lanes.observeCode('t', 1);
    lanes.submitCode('t', 'my edit');
    await lanes.flush('t');
    expect(sidecar.stored).toEqual({ code: 'my edit', revision: 2 });

    // With an unsaved edit held, a newer record does not move the base: the save reports it.
    sidecar.hold(true);
    lanes.submitCode('t', 'held');
    sidecar.otherWindowSaves('elsewhere');
    lanes.observeCode('t', 3);
    sidecar.release();
    await expect(lanes.flush('t')).rejects.toThrow('saved from elsewhere');
  });

  it('a newer record that arrives while a failed text waits does not move the base', async () => {
    const sidecar = fakeSidecar();
    const lanes = createSaveLanes(sidecar.writers);
    sidecar.failNext(new Error('down'));
    lanes.submitCode('t', 'mine');
    await lanes.flush('t').catch(() => undefined);
    sidecar.otherWindowSaves('theirs');
    lanes.observeCode('t', 1);
    // The retry is still based on revision 0, so it meets the other text instead of replacing it.
    await expect(lanes.flush('t')).rejects.toThrow('saved from elsewhere');
    expect(sidecar.stored).toEqual({ code: 'theirs', revision: 1 });
  });

  it('accepts a record only while it holds nothing and the record is not older than its base', async () => {
    const sidecar = fakeSidecar();
    const lanes = createSaveLanes(sidecar.writers);
    expect(lanes.acceptsRecord('never-edited', 0)).toBe(true);
    sidecar.hold(true);
    lanes.submitCode('t', 'typed');
    expect(lanes.acceptsRecord('t', 0)).toBe(false);
    sidecar.release();
    await lanes.flush('t');
    expect([lanes.acceptsRecord('t', 0), lanes.acceptsRecord('t', 1)]).toEqual([false, true]);
  });

  it('a failure or a conflict keeps the text typed while the save was on the wire, not the sent one', async () => {
    const sidecar = fakeSidecar();
    const lanes = createSaveLanes(sidecar.writers);
    sidecar.hold(true);
    lanes.submitCode('t', 'a');
    lanes.submitCode('t', 'ab');
    sidecar.failNext(new Error('down'));
    sidecar.release();
    await lanes.flush('t').catch(() => undefined);
    sidecar.hold(false);
    await lanes.flush('t');
    expect(sidecar.stored).toEqual({ code: 'ab', revision: 1 });

    sidecar.hold(true);
    lanes.submitCode('t', 'mine');
    sidecar.otherWindowSaves('theirs');
    lanes.submitCode('t', 'mine, typed on');
    sidecar.release();
    await lanes.flush('t').catch(() => undefined);
    sidecar.hold(false);
    lanes.resolveConflict('t', 'mine');
    await lanes.flush('t');
    expect(sidecar.stored.code).toBe('mine, typed on');
  });

  it('a record older than the base does not move it back', async () => {
    const sidecar = fakeSidecar();
    const lanes = createSaveLanes(sidecar.writers);
    lanes.submitCode('t', 'one');
    lanes.submitCode('t', 'two');
    await lanes.flush('t');
    lanes.observeCode('t', 0);
    lanes.submitCode('t', 'three');
    await lanes.flush('t');
    expect(sidecar.sent.at(-1)).toEqual({
      code: 'three',
      expectedRevision: sidecar.stored.revision - 1
    });
    expect(sidecar.stored.code).toBe('three');
  });

  it('flushAll saves what every tab holds and never rejects', async () => {
    const sidecar = fakeSidecar();
    const lanes = createSaveLanes(sidecar.writers);
    sidecar.failNext(new Error('down'));
    lanes.submitCode('t', 'x');
    await expect(lanes.flushAll()).resolves.toBeUndefined();
    // The failed text waits; the next flushAll (a window close) sends it.
    await lanes.flushAll();
    expect(sidecar.stored.code).toBe('x');
  });
});

describe('the content and builder lanes', () => {
  it('send the latest text and state, one at a time, and flush with the code lane', async () => {
    const contents: string[] = [];
    const states: string[] = [];
    let releaseContent: () => void = () => {};
    const lanes = createSaveLanes({
      setCode: async () => ({ status: 'missing' }),
      setContent: ({ content }) =>
        new Promise((resolve) => {
          contents.push(content);
          releaseContent = () => resolve(undefined);
        }),
      setRequest: async () => ({ status: 'saved' as const, requestRevision: 1 }),
      setBuilderState: async ({ builderCollectionName }) => {
        states.push(builderCollectionName);
      }
    });
    lanes.submitContent('m', '# a');
    lanes.submitContent('m', '# ab');
    lanes.submitBuilder('m', { builderStages: [], builderCollectionName: 'orders' });
    await tick();
    expect(contents).toEqual(['# a']);
    const flushed = lanes.flush('m');
    releaseContent();
    await tick();
    releaseContent();
    await flushed;
    expect([contents, states]).toEqual([['# a', '# ab'], ['orders']]);
    expect(lanes.latestContent('m')).toBe('# ab');
  });

  it('flush waits for tracked work of the tab, and a failed one does not fail it', async () => {
    const lanes = createSaveLanes({
      setCode: async () => ({ status: 'missing' }),
      setContent: async () => undefined,
      setRequest: async () => ({ status: 'saved' as const, requestRevision: 1 }),
      setBuilderState: async () => undefined
    });
    let land: () => void = () => {};
    lanes.track('t', new Promise<void>((resolve) => (land = resolve)));
    lanes.track('t', Promise.reject(new Error('the target write failed')));
    let flushed = false;
    void lanes.flush('t').then(() => {
      flushed = true;
    });
    await tick();
    expect(flushed).toBe(false);
    // Another tab's flush does not wait for it.
    await lanes.flush('other');
    land();
    await tick();
    expect(flushed).toBe(true);
  });

  it('release forgets a tab that left the window: its base, its text and its tracked work', async () => {
    const sidecar = fakeSidecar();
    const lanes = createSaveLanes(sidecar.writers);
    lanes.submitCode('t', 'one');
    await lanes.flush('t');
    lanes.submitContent('t', '# kept');
    await lanes.flush('t');
    expect([lanes.acceptsRecord('t', 0), lanes.latestContent('t')]).toEqual([false, '# kept']);
    lanes.track('t', new Promise(() => {}));
    lanes.release('t');
    expect([lanes.acceptsRecord('t', 0), lanes.latestContent('t')]).toEqual([true, undefined]);
    await lanes.flush('t');
  });

  it('release drops the builder lane too: a flush after it waits for nothing', async () => {
    const lanes = createSaveLanes({
      setCode: async () => ({ status: 'missing' }),
      setContent: async () => undefined,
      setRequest: async () => ({ status: 'saved' as const, requestRevision: 1 }),
      setBuilderState: () => new Promise(() => {})
    });
    lanes.submitBuilder('t', { builderStages: [], builderCollectionName: 'orders' });
    lanes.release('t');
    let flushed = false;
    void lanes.flush('t').then(() => {
      flushed = true;
    });
    await tick();
    expect(flushed).toBe(true);
  });

  it('a failed markdown or builder save keeps its message until a later save succeeds', async () => {
    let fail = true;
    const answer = async () => {
      if (fail) throw new Error('disk full');
      return undefined;
    };
    const lanes = createSaveLanes({
      setCode: async () => ({ status: 'missing' }),
      setContent: answer,
      setRequest: async () => ({ status: 'saved' as const, requestRevision: 1 }),
      setBuilderState: answer
    });
    lanes.submitContent('m', '# a');
    lanes.submitBuilder('m', { builderStages: [], builderCollectionName: 'orders' });
    await tick();
    expect([lanes.contentFailure('m').value, lanes.builderFailure('m').value]).toEqual([
      'disk full',
      'disk full'
    ]);
    fail = false;
    await lanes.flush('m');
    expect([lanes.contentFailure('m').value, lanes.builderFailure('m').value]).toEqual([
      null,
      null
    ]);
  });

  it('marks a tab not saved for as long as a lane is failed, and counts one episode', async () => {
    let fail = true;
    const answer = async () => {
      if (fail) throw new Error('disk full');
      return undefined;
    };
    const lanes = createSaveLanes({
      setCode: async () => {
        if (fail) throw new Error('disk full');
        return { status: 'saved', revision: 1 };
      },
      setContent: answer,
      setRequest: async () => ({ status: 'saved' as const, requestRevision: 1 }),
      setBuilderState: answer
    });
    lanes.submitContent('m', '# a');
    await tick();
    expect([...lanes.unsaved.value]).toEqual([['m', 'disk full']]);
    expect(lanes.unsavedEpisode('m').value).toBe(1);
    // A second failure with the same reason, and failures of the tab's other lanes: one episode.
    lanes.submitContent('m', '# ab');
    lanes.submitBuilder('m', { builderStages: [], builderCollectionName: 'orders' });
    lanes.submitCode('m', 'db.x.find()');
    await tick();
    expect(lanes.unsavedEpisode('m').value).toBe(1);
    // Every lane saved again: the mark goes. The next failure starts episode 2.
    fail = false;
    await lanes.flush('m');
    expect(lanes.unsaved.value.size).toBe(0);
    fail = true;
    lanes.submitContent('m', '# abc');
    await tick();
    expect(lanes.unsavedEpisode('m').value).toBe(2);
    lanes.release('m');
    expect(lanes.unsaved.value.size).toBe(0);
  });

  it('flush and flushAll wait for the markdown and builder saves too', async () => {
    const releases: (() => void)[] = [];
    const held = () => new Promise<undefined>((resolve) => releases.push(() => resolve(undefined)));
    const lanes = createSaveLanes({
      setCode: async () => ({ status: 'missing' }),
      setContent: held,
      setRequest: async () => ({ status: 'saved' as const, requestRevision: 1 }),
      setBuilderState: held
    });
    lanes.submitContent('m', '# a');
    lanes.submitBuilder('b', { builderStages: [], builderCollectionName: 'orders' });
    let flushedB = false;
    let flushedAll = false;
    void lanes.flush('b').then(() => {
      flushedB = true;
    });
    void lanes.flushAll().then(() => {
      flushedAll = true;
    });
    await tick();
    expect([flushedB, flushedAll]).toEqual([false, false]);
    releases[1]?.();
    await tick();
    expect([flushedB, flushedAll]).toEqual([true, false]);
    releases[0]?.();
    await tick();
    expect(flushedAll).toBe(true);
  });
});
