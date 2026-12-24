/**
 * A console run's error panel: the
 * app's error panel with the title, the pill and the message of `errorPanelOf`, the message as
 * the server sent it after the scrub. Copy writes the message. Retry runs the command again,
 * but not a write whose end is not known: after a time limit, a lost connection or an
 * interrupted run the server may have done it. Show in editor selects a refused line
 * while this window knows where the command was. Check keys opens a read draft of the
 * keys a write that may have run names. The run's notices show above it.
 */
import { useValue } from '@kontsedal/olas-react';
import { InlineError } from '@renderer/components/errorBoundary';
import type { RedisConsoleApi } from '@renderer/features/redis/console/redisConsole.controller';
import {
  errorPanelOf,
  type RedisOutcome
} from '@renderer/features/redis/console/redisConsole.result';
import { Button } from '@renderer/primitives/form/button';
import { CHECK_KEYS_TITLE } from '@renderer/workspace/providers/redis/openRedisCheck';
import type { RedisError } from '@shared/providers/redis/redisResult';
import { MdOpenInNew } from 'react-icons/md';
import { RedisConsoleNotices } from './redisConsoleNotices';

/** The outcomes whose write may have run on the server. */
const UNKNOWN_END: ReadonlySet<RedisOutcome['kind']> = new Set([
  'timeout',
  'interrupted',
  'connectionLost'
]);

export function RedisConsoleError({
  api,
  outcome
}: {
  api: RedisConsoleApi;
  outcome: Extract<RedisOutcome, { error: RedisError }>;
}) {
  const refusedLine = useValue(api.refusedLine);
  const previous = useValue(api.previous);
  const checkText = useValue(api.checkText);
  const panel = errorPanelOf(outcome);
  // A result of an older text has no Retry: the command it ran may be gone.
  const retry =
    panel.actions.includes('retry') &&
    !previous &&
    !(outcome.result.commandClass === 'write' && UNKNOWN_END.has(outcome.kind));
  const showInEditor = panel.actions.includes('showInEditor') && refusedLine !== null;
  // A write that may have run: the keys it names can be read before anything runs again.
  const check =
    outcome.result.commandClass === 'write' &&
    (outcome.kind === 'unknown' || UNKNOWN_END.has(outcome.kind));
  return (
    <div className="flex flex-col h-full" role="alert" data-testid="redis-console-error">
      <RedisConsoleNotices notices={outcome.result.notices} />
      <div className="flex-1 min-h-0">
        {/* An empty pill draws none, and the message is never parsed for one. */}
        <InlineError
          error={panel.message}
          title={panel.title}
          badge={panel.pill ?? ''}
          tone={panel.tone}
          prose={panel.prose}
        >
          {(retry || showInEditor || check) && (
            <div className="flex flex-wrap items-center gap-2 mt-3">
              {showInEditor && (
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={api.showInEditor}
                  data-testid="redis-error-show"
                >
                  Show in editor
                </Button>
              )}
              {check && (
                <Button
                  variant="secondary"
                  size="xs"
                  onClick={api.checkKeys}
                  disabled={checkText === null}
                  title={
                    checkText === null
                      ? 'The text changed since this command ran.'
                      : CHECK_KEYS_TITLE
                  }
                  data-testid="redis-error-check"
                >
                  <MdOpenInNew size={13} aria-hidden="true" />
                  Check keys
                </Button>
              )}
              {/* Retry is the panel's main action, so it is a button, not a ghost. */}
              {retry && (
                <Button
                  variant="secondary"
                  size="xs"
                  onClick={api.retry}
                  data-testid="redis-error-retry"
                >
                  Retry
                </Button>
              )}
            </div>
          )}
        </InlineError>
      </div>
    </div>
  );
}
