/**
 * A Redis console's result area: the SQL
 * draft's shell over the console's outcome. The spinner with the elapsed seconds while a run is
 * on, the words before a first run, the reply (`redisConsoleReadResult.tsx`), the Query Error
 * panel (`redisConsoleError.tsx`), the stop words, and the words of a result that was not saved
 * or that this build cannot read. One polite live region says the phase and the outcome. Escape
 * leaves window fullscreen, as on a query tab.
 */
import { useValue } from '@kontsedal/olas-react';
import type {
  ConsolePhase,
  RedisConsoleApi
} from '@renderer/features/redis/console/redisConsole.controller';
import {
  itemCount,
  itemNoun,
  scalarLine
} from '@renderer/features/redis/console/redisConsole.reply';
import {
  REDIS_NOT_SAVED_TEXT,
  REDIS_UNAVAILABLE_TEXT,
  type RedisOutcome,
  stopWordsOf
} from '@renderer/features/redis/console/redisConsole.result';
import { Running, StateFrame } from '@renderer/features/sqlQuery/resultArea/providerResultFrame';
import { Button } from '@renderer/primitives/form/button';
import { ResultMessage } from '@renderer/results/components/resultFrame';
import type { RedisResult } from '@shared/providers/redis/redisResult';
import { type ReactNode, useEffect } from 'react';
import { RedisConsoleError } from './redisConsoleError';
import { RedisConsoleNotices } from './redisConsoleNotices';
import { RedisConsoleReadResult } from './redisConsoleReadResult';

/** The words before anything ran in a console. */
export const CONSOLE_NOT_RUN_TEXT = 'Run a command to see its reply';

/** What the live region says: the phase while a run is on, then the outcome once. */
export function announcement(phase: ConsolePhase, outcome: RedisOutcome): string {
  if (phase === 'running') return 'Running';
  if (phase === 'stopping') return 'Stopping';
  switch (outcome.kind) {
    case 'success': {
      const count = itemCount(outcome.result.reply);
      const noun = itemNoun(outcome.result.reply);
      const items = `${count.toLocaleString('en-US')} ${count === 1 ? noun.one : noun.many}`;
      if (outcome.result.writeOutcome !== 'committed') return items;
      if (outcome.result.notices?.some((notice) => notice.code === 'block-failed')) {
        return 'Partly failed. At least one command in the block answered an error.';
      }
      // A write answered from its receipt has no reply to read out.
      if (outcome.result.reply === undefined) return 'Committed. Monghoul did not keep the reply.';
      // A write's answer is the server's count, so `(integer) 0` is read out as it is.
      const scalar = scalarLine(outcome.result.reply);
      return `Committed. The server answered ${scalar ?? items}.`;
    }
    case 'cancelled': {
      const words = stopWordsOf(outcome.result);
      return `${words.title} ${words.detail}`;
    }
    case 'notSaved':
      return REDIS_NOT_SAVED_TEXT;
    // An error has its own alert; the region says nothing more.
    default:
      return '';
  }
}

export function RedisConsoleResult({
  api,
  title,
  tabFullscreenTarget
}: {
  api: RedisConsoleApi;
  /** The tab's title, for the export's file name. */
  title: string;
  tabFullscreenTarget: HTMLElement | null;
}) {
  const phase = useValue(api.phase);
  const outcome = useValue(api.outcome);
  const startedAt = useValue(api.startedAt);
  const { grid } = api.table;
  const fullscreen = useValue(grid.fullscreen);

  // Escape leaves window fullscreen, as on a query tab (the DOM read here, the rule in the grid).
  useEffect(() => {
    if (fullscreen !== 'window') return;
    const handler = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      const active = document.activeElement;
      grid.exitWindowFullscreen(
        active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement
      );
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [grid, fullscreen]);

  return (
    <div
      className="h-full flex flex-col min-h-0 bg-background-secondary text-xs"
      data-testid="redis-console-result"
    >
      <span className="sr-only" role="status" data-testid="result-announcement">
        {announcement(phase, outcome)}
      </span>
      <div className="flex-1 min-h-0 relative">
        {/* A review keeps the last reply on screen: nothing was sent yet. */}
        {phase === 'running' || phase === 'stopping' ? (
          <StateFrame grid={grid} tabFullscreenTarget={tabFullscreenTarget}>
            <Running startedAt={startedAt} detail={phase === 'stopping' ? 'Stopping…' : null} />
          </StateFrame>
        ) : outcome.kind === 'success' ? (
          <RedisConsoleReadResult
            api={api}
            result={outcome.result}
            title={title}
            tabFullscreenTarget={tabFullscreenTarget}
          />
        ) : (
          <StateFrame grid={grid} tabFullscreenTarget={tabFullscreenTarget}>
            <OutcomeBody api={api} outcome={outcome} />
          </StateFrame>
        )}
      </div>
    </div>
  );
}

function OutcomeBody({ api, outcome }: { api: RedisConsoleApi; outcome: RedisOutcome }): ReactNode {
  switch (outcome.kind) {
    case 'success':
      return null;
    case 'never':
      return (
        <ResultMessage data-testid="redis-console-never">{CONSOLE_NOT_RUN_TEXT}</ResultMessage>
      );
    case 'unavailable':
      return <ResultMessage>{REDIS_UNAVAILABLE_TEXT}</ResultMessage>;
    case 'notSaved':
      return (
        <ResultMessage data-testid="redis-console-not-saved">{REDIS_NOT_SAVED_TEXT}</ResultMessage>
      );
    case 'cancelled':
      return <StoppedBody api={api} result={outcome.result} />;
    default:
      return <RedisConsoleError api={api} outcome={outcome} />;
  }
}

/**
 * A stopped command: the stop's words, the run's notices, and Run again. A stopped
 * write that went out is an unknown outcome, never this, so Run again sends no write twice; a
 * result of an older text has no Run again, as Retry has none.
 */
function StoppedBody({ api, result }: { api: RedisConsoleApi; result: RedisResult }) {
  // Only the command this window ran: else Run again would run the one at the caret.
  const canRunAgain = useValue(api.canRunAgain);
  const words = stopWordsOf(result);
  return (
    <ResultMessage
      data-testid="redis-console-stopped"
      logs={<RedisConsoleNotices notices={result.notices} />}
      action={
        !canRunAgain ? null : (
          <Button
            variant="secondary"
            size="xs"
            onClick={api.retry}
            data-testid="redis-stopped-run-again"
          >
            Run again
          </Button>
        )
      }
    >
      {words.title} {words.detail}
    </ResultMessage>
  );
}
