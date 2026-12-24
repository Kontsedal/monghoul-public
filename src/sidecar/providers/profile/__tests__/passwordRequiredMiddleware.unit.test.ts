/**
 * Every procedure answers a missing session password with `PASSWORD_REQUIRED`, the constant the
 * renderer branches on to open a password prompt instead of showing an error. The mapping is a
 * middleware on `procedure` (`sidecar/trpc.ts`), so this file tests that seam, not one router.
 */

import { describe, expect, it } from 'bun:test';
import {
  PASSWORD_REQUIRED,
  PasswordRequiredError
} from '@sidecar/providers/profile/sessionPasswords';
import { createCallerFactory, procedure, router } from '@sidecar/trpc';
import { TRPCError } from '@trpc/server';

const testRouter = router({
  direct: procedure.query(() => {
    throw new PasswordRequiredError('conn-1');
  }),
  wrapped: procedure.query(() => {
    throw new Error('Failed to sync databases', { cause: new PasswordRequiredError('conn-1') });
  }),
  unrelated: procedure.query(() => {
    throw new Error('Connection refused');
  }),
  alreadyMapped: procedure.query(() => {
    throw new TRPCError({ code: 'UNAUTHORIZED', message: PASSWORD_REQUIRED });
  }),
  refused: procedure.query(() => {
    throw new PasswordRequiredError('conn-1', 'password authentication failed for user "ana"');
  }),
  fine: procedure.query(() => 'ok')
});

const caller = createCallerFactory(testRouter)({});

/** The thrown value, or `undefined` if the call resolved. */
async function reject(run: () => Promise<unknown>): Promise<any> {
  try {
    await run();
    return undefined;
  } catch (error) {
    return error;
  }
}

describe('the PASSWORD_REQUIRED middleware', () => {
  it('maps a PasswordRequiredError thrown by any procedure', async () => {
    const error = await reject(() => caller.direct());

    expect(error).toBeInstanceOf(TRPCError);
    expect(error.code).toBe('UNAUTHORIZED');
    expect(error.message).toBe(PASSWORD_REQUIRED);
  });

  it('finds one a service wrapped in a message of its own', async () => {
    // A sync that reports "Failed to sync databases" and keeps the real reason as `cause` is
    // still a missing password, and the renderer still has to prompt rather than toast.
    const error = await reject(() => caller.wrapped());

    expect(error.code).toBe('UNAUTHORIZED');
    expect(error.message).toBe(PASSWORD_REQUIRED);
  });

  it('leaves an unrelated failure exactly as it was', async () => {
    const error = await reject(() => caller.unrelated());

    expect(error.message).toBe('Connection refused');
    expect(error.code).not.toBe('UNAUTHORIZED');
  });

  it('no-ops for `connect`, which does its own mapping', async () => {
    // `connect` has to answer a REJECTED password too, which is a different error entirely, so
    // it keeps its hand-written branches. The `TRPCError` it throws has no `PasswordRequiredError`
    // cause, so this middleware passes it through rather than re-wrapping it.
    const error = await reject(() => caller.alreadyMapped());

    expect(error.code).toBe('UNAUTHORIZED');
    expect(error.message).toBe(PASSWORD_REQUIRED);
  });

  it('does not touch a call that succeeds', async () => {
    expect(await caller.fine()).toBe('ok');
  });

  it('carries the server refusal of a typed password to the client, for the prompt', async () => {
    const error = await reject(() => caller.refused());
    expect([error.code, error.message]).toEqual(['UNAUTHORIZED', PASSWORD_REQUIRED]);
    const format = (testRouter._def._config as { errorFormatter: (opts: unknown) => unknown })
      .errorFormatter;
    const shape = { message: error.message, code: -32001, data: { code: 'UNAUTHORIZED' } };
    const formatted = format({
      error,
      shape,
      type: 'query',
      path: 'refused',
      input: undefined,
      ctx: {}
    });
    expect(formatted).toMatchObject({
      data: { passwordRefused: 'password authentication failed for user "ana"' }
    });
    const plain = await reject(() => caller.direct());
    const first = format({
      error: plain,
      shape,
      type: 'query',
      path: 'direct',
      input: undefined,
      ctx: {}
    });
    expect((first as { data: object }).data).not.toHaveProperty('passwordRefused');
    expect(new PasswordRequiredError('conn-1', 'x').message).toBe(
      'The server refused the password: x'
    );
  });
});
