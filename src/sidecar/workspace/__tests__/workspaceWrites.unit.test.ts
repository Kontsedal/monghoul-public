import { describe, expect, it } from 'bun:test';
import { WorkspaceWrites } from '@sidecar/workspace/workspaceWrites';
import { rejection } from '@tests/helpers/rejection';

/** The structural write lock of the workspace. */
describe('WorkspaceWrites', () => {
  const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 1));

  it('runs the work in the order it arrived, one at a time', async () => {
    const writes = new WorkspaceWrites();
    const steps: string[] = [];
    const work = (name: string) => async () => {
      steps.push(`${name}:start`);
      await tick();
      await tick();
      steps.push(`${name}:end`);
      return name;
    };
    const answers = await Promise.all([writes.run(work('a')), writes.run(work('b'))]);
    expect(answers).toEqual(['a', 'b']);
    expect(steps).toEqual(['a:start', 'a:end', 'b:start', 'b:end']);
  });

  it('gives a failure to its caller and goes on with the next work', async () => {
    const writes = new WorkspaceWrites();
    const failed = writes.run(async () => {
      throw new Error('boom');
    });
    const next = writes.run(async () => 'next');
    expect((await rejection(failed)).message).toBe('boom');
    expect(await next).toBe('next');
  });

  it('runs a nested take directly, so the holder does not wait for itself', async () => {
    const writes = new WorkspaceWrites();
    const steps: string[] = [];
    const outer = writes.run(async () => {
      steps.push('outer:start');
      await tick();
      const inner = await writes.run(async () => {
        await tick();
        steps.push('inner');
        return 'inner';
      });
      steps.push('outer:end');
      return inner;
    });
    const later = writes.run(async () => {
      steps.push('later');
    });
    expect(await outer).toBe('inner');
    await later;
    expect(steps).toEqual(['outer:start', 'inner', 'outer:end', 'later']);
  });

  it('queues a callback the holder started and did not await, once the holder released', async () => {
    const writes = new WorkspaceWrites();
    const steps: string[] = [];
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let detached: Promise<void> | undefined;
    await writes.run(async () => {
      detached = gate.then(() =>
        writes.run(async () => {
          await tick();
          steps.push('detached');
        })
      );
    });
    const blocker = writes.run(async () => {
      release();
      await tick();
      await tick();
      steps.push('blocker');
    });
    await Promise.all([blocker, detached]);
    expect(steps).toEqual(['blocker', 'detached']);
  });
});
