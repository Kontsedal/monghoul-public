import { describe, expect, it } from 'bun:test';
import {
  bindsValues,
  boundValuesOf,
  hideBoundValues,
  markBoundValues
} from '@sidecar/providers/sql/run/sqlBoundValues';

/** A run's bound values in an error message. */

describe('hideBoundValues', () => {
  it('hides a quoted or bracketed value at any length, and any value of four characters or more', () => {
    expect(hideBoundValues('invalid input syntax for type integer: "abc"', ['abc'])).toBe(
      'invalid input syntax for type integer: "[redacted]"'
    );
    expect(hideBoundValues('Key (id)=(7) already exists', ['7'])).toBe(
      'Key (id)=([redacted]) already exists'
    );
    expect(hideBoundValues("expected 'q' here", ['q'])).toBe("expected '[redacted]' here");
    expect(hideBoundValues('value hunter2 in prose', ['hunter2'])).toBe(
      'value [redacted] in prose'
    );
    // A short value in prose stays, so the message stays readable.
    expect(hideBoundValues('row 1 of 7 failed', ['1'])).toBe('row 1 of 7 failed');
  });

  it('hides the longest first, so a value inside another one does not split it', () => {
    expect(hideBoundValues('abcdef and abcd', ['abcd', 'abcdef'])).toBe(
      '[redacted] and [redacted]'
    );
  });

  it('takes the values of one character or more, and no NULL', () => {
    expect(boundValuesOf([{ text: 'a' }, { text: '' }, { text: null }, { text: 'bc' }])).toEqual([
      'a',
      'bc'
    ]);
  });
});

describe('markBoundValues', () => {
  const executor = {
    providerId: 'postgresql',
    execute: async (_input: { request: unknown }, _ctx: never) => ({
      status: 'error' as const,
      result: { providerId: 'postgresql', error: { message: 'm' } }
    }),
    failedResult: (_input: { request: unknown }, message: string) => ({ error: { message } })
  };
  const marked = markBoundValues(executor);
  const request = (parameters: unknown[]) => ({ request: { text: 'SELECT $1', parameters } });

  it('marks the result of a run that binds a value, and of a run that threw', async () => {
    const run = await marked.execute(request([{ name: '1', text: 'x' }]), undefined as never);
    expect(run.result).toMatchObject({ boundValues: true, error: { message: 'm' } });
    expect(marked.failedResult?.(request([{ name: '1', text: 'x' }]), 'boom') as unknown).toEqual({
      error: { message: 'boom' },
      boundValues: true
    });
    expect(marked.providerId).toBe('postgresql');
  });

  it('leaves a run with no value, or with NULL only, as it is', async () => {
    for (const parameters of [[], [{ name: '1', text: null }]]) {
      const run = await marked.execute(request(parameters), undefined as never);
      expect(run.result).not.toHaveProperty('boundValues');
      expect(marked.failedResult?.(request(parameters), 'boom')).toEqual({
        error: { message: 'boom' }
      });
    }
    expect(bindsValues(undefined)).toBe(false);
  });
});

describe('markBoundValues: whose values', () => {
  const executor = {
    execute: async (_input: unknown, _ctx: never) => ({ result: { error: { message: 'm' } } })
  };
  const marked = markBoundValues(executor);
  const request = { text: 'SELECT $1', parameters: [{ name: '1', text: 'x' }] };
  const run = (input: Record<string, unknown>) =>
    marked.execute({ request, ...input } as never, undefined as never);

  it("leaves an assistant's own run unmarked: it sent the values", async () => {
    expect((await run({ authorization: { kind: 'mcp' } })).result).not.toHaveProperty(
      'boundValues'
    );
  });

  it("marks the user's Run, of an assistant's draft too, and an approved review", async () => {
    expect((await run({ authorization: { kind: 'user' } })).result).toHaveProperty(
      'boundValues',
      true
    );
    expect(
      (await run({ authorization: { kind: 'mcp' }, reviewClaim: true })).result
    ).toHaveProperty('boundValues', true);
  });
});

describe('markBoundValues: refusals', () => {
  const refused = { error: { message: 'read-only' } };
  const executor = {
    execute: async (_input: unknown, _ctx: never) => ({ result: {} }),
    refuse: (_input: unknown) => ({ message: 'read-only', result: refused }),
    refusalResult: (_input: unknown, message: string) => ({ error: { message } }),
    writeBusy: (_input: unknown) => ({ message: 'busy', result: { error: { message: 'busy' } } })
  };
  const marked = markBoundValues(executor);
  const input = (text: string | null) =>
    ({
      request: { text: 'UPDATE t SET v = 1 WHERE pin = $1', parameters: [{ name: '1', text }] },
      authorization: { kind: 'user' }
    }) as never;

  it("marks a refusal's result, a plain refusal's and a busy tab's when the run binds a value", () => {
    expect(marked.refuse?.(input('0042')) as unknown).toEqual({
      message: 'read-only',
      result: { ...refused, boundValues: true }
    });
    expect(marked.refusalResult?.(input('0042'), 'no') as unknown).toEqual({
      error: { message: 'no' },
      boundValues: true
    });
    expect(marked.writeBusy?.(input('0042')) as unknown).toEqual({
      message: 'busy',
      result: { error: { message: 'busy' }, boundValues: true }
    });
  });

  it('leaves them as they are with no value, and a refusal with no result', () => {
    expect(marked.refuse?.(input(null))).toEqual({ message: 'read-only', result: refused });
    const plain = markBoundValues({
      ...executor,
      refuse: (_input: unknown) => ({ message: 'no' })
    });
    expect(plain.refuse?.(input('0042'))).toEqual({ message: 'no' });
    expect(
      markBoundValues({ ...executor, refuse: (_input: unknown) => undefined }).refuse?.(input('x'))
    ).toBe(undefined);
  });
});
