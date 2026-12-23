/**
 * The roots' error sink: a cancelled call is not a failure. The abort link names every aborted tRPC
 * call `AbortError`, which the sink drops with olas's own check.
 */

import { trpcAbortError } from '@renderer/platform/trpcLinks';
import { onRootError } from '@renderer/root';
import { logger } from '@renderer/utils/logger';
import { afterEach, describe, expect, it, vi } from 'vitest';

const context = { kind: 'effect', controllerPath: ['app', 'sidebar'] } as never;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('onRootError', () => {
  it('drops an aborted call and logs a real failure', () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => {});

    onRootError(trpcAbortError(new DOMException('aborted', 'AbortError')), context);
    onRootError(new DOMException('Superseded', 'AbortError'), context);
    expect(error).not.toHaveBeenCalled();

    const failure = new Error('sidecar down');
    onRootError(failure, context);
    expect(error).toHaveBeenCalledWith('olas: uncaught controller error', failure, {
      kind: 'effect',
      controllerPath: 'app > sidebar'
    });
  });
});
