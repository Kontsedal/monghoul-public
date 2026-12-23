import { describe, expect, it } from 'bun:test';
import {
  currentAttemptScope,
  SYSTEM_SCOPE,
  withAttemptScope
} from '@sidecar/operations/attemptScope';

/**
 * The attempt scope: the parent, origin and source an attempt reads when it starts. It follows each
 * await, a nested scope hides the outer one, and no scope is `system`.
 */

const QUERY = { parentOperationId: 'q-1', origin: 'user', source: 'editor' } as const;
const TOOL = { parentOperationId: 'q-2', origin: 'mcp', source: 'mcp' } as const;

describe('the attempt scope', () => {
  it('outside every scope is system, background, with no parent', () => {
    expect(currentAttemptScope()).toEqual({
      parentOperationId: null,
      origin: 'system',
      source: 'background'
    });
    expect(currentAttemptScope()).toBe(SYSTEM_SCOPE);
    expect(Object.isFrozen(SYSTEM_SCOPE)).toBe(true);
  });

  it('follows the awaits inside the scope, and ends with it', async () => {
    const seen = await withAttemptScope(QUERY, async () => {
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 1));
      return currentAttemptScope();
    });
    expect(seen).toEqual(QUERY);
    expect(currentAttemptScope()).toBe(SYSTEM_SCOPE);
  });

  it('a nested scope hides the outer one, and the outer one comes back after it', async () => {
    const seen: unknown[] = [];
    await withAttemptScope(QUERY, async () => {
      seen.push(currentAttemptScope().parentOperationId);
      await withAttemptScope(TOOL, async () => {
        await Promise.resolve();
        seen.push(currentAttemptScope().parentOperationId);
      });
      seen.push(currentAttemptScope().parentOperationId);
    });
    expect(seen).toEqual(['q-1', 'q-2', 'q-1']);
  });

  it('a promise made inside the scope keeps it, also when a caller outside awaits it', async () => {
    // A shared start: the first caller makes the promise, a later waiter awaits it.
    let shared: Promise<string | null> | null = null;
    const start = () =>
      (shared ??= (async () => {
        await new Promise((resolve) => setTimeout(resolve, 1));
        return currentAttemptScope().parentOperationId;
      })());
    const first = withAttemptScope(QUERY, start);
    const waiter = withAttemptScope(TOOL, start);
    expect(await Promise.all([first, waiter])).toEqual(['q-1', 'q-1']);
  });

  it('two scopes in flight at once do not mix', async () => {
    const run = (scope: typeof QUERY | typeof TOOL, delay: number) =>
      withAttemptScope(scope, async () => {
        await new Promise((resolve) => setTimeout(resolve, delay));
        return currentAttemptScope().origin;
      });
    expect(await Promise.all([run(QUERY, 5), run(TOOL, 1)])).toEqual(['user', 'mcp']);
  });
});
