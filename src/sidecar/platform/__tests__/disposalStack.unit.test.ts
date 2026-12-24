import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { DisposalStack } from '@sidecar/platform/disposalStack';
import { logger } from '@sidecar/platform/logger';
import { rejection } from '@tests/helpers/rejection';

/**
 * The sidecar's shutdown: start-up pushes the close of each thing it builds, and the shutdown,
 * or a start-up that fails, closes them in reverse.
 */

const spies: { mockRestore(): void }[] = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

/** A start-up of `names` steps that pushes each step's close and throws at `failAt`. */
async function startUp(stack: DisposalStack, names: string[], closed: string[], failAt = -1) {
  for (const [index, name] of names.entries()) {
    if (index === failAt) throw new Error(`step ${name} failed`);
    stack.push({ name, close: () => void closed.push(name), failedLine: `Error closing ${name}` });
  }
}

const STEPS = ['database', 'telemetry', 'provider runtime', 'timers', 'HTTP server'];

describe('DisposalStack', () => {
  it('closes in the reverse of the order things were built, once', async () => {
    const stack = new DisposalStack();
    const closed: string[] = [];
    await startUp(stack, STEPS, closed);
    const first = stack.dispose();
    expect(stack.dispose()).toBe(first);
    await first;
    await stack.dispose();
    expect(closed).toEqual([...STEPS].reverse());
  });

  it('a start-up that fails at each step closes exactly what it built, in reverse', async () => {
    for (let failAt = 0; failAt < STEPS.length; failAt++) {
      const stack = new DisposalStack();
      const closed: string[] = [];
      expect((await rejection(startUp(stack, STEPS, closed, failAt))).message).toContain('failed');
      await stack.dispose();
      expect(closed).toEqual(STEPS.slice(0, failAt).reverse());
    }
  });

  it('a close that fails logs its line, and the next one still runs', async () => {
    const errors = spyOn(logger, 'error');
    const infos = spyOn(logger, 'info');
    spies.push(errors, infos);
    const stack = new DisposalStack();
    const closed: string[] = [];
    stack.push({
      name: 'store',
      close: () => void closed.push('store'),
      closedLine: 'Store closed',
      failedLine: 'x'
    });
    stack.push({
      name: 'telemetry',
      close: async () => {
        throw new Error('flush failed');
      },
      failedLine: 'Error shutting down telemetry'
    });
    await stack.dispose();
    expect(closed).toEqual(['store']);
    expect(errors.mock.calls.map((call) => call[1])).toContain('Error shutting down telemetry');
    expect(infos.mock.calls.map((call) => call[0])).toContain('Store closed');
  });

  it('a signal during start-up closes what was built; a step that ends after it closes at once', async () => {
    const stack = new DisposalStack();
    const closed: string[] = [];
    await startUp(stack, STEPS.slice(0, 2), closed);
    // The signal: the shutdown begins while start-up still runs.
    const shutdown = stack.dispose();
    expect(stack.closing).toBe(true);
    // A step that was in flight finishes and pushes its close.
    stack.push({
      name: 'late runtime',
      close: () => void closed.push('late runtime'),
      failedLine: 'x'
    });
    await shutdown;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(closed).toEqual(['telemetry', 'database', 'late runtime']);
    // A second shutdown closes nothing again.
    await stack.dispose();
    expect(closed).toHaveLength(3);
  });
});
