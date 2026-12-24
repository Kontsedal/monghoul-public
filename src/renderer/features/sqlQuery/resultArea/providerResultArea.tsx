import { useValue } from '@kontsedal/olas-react';
import { pagerOf } from '@renderer/features/sqlQuery/grid/providerGrid';
import type {
  ErrorLink,
  ProviderQueryApi,
  RunPhase
} from '@renderer/features/sqlQuery/providerQuery.controller';
import {
  type ResultOutcome,
  statusParts,
  WRITE_NOT_SAVED_TEXT
} from '@renderer/features/sqlQuery/resultArea/providerQuery.result';
import { NOT_RUN_TEXT, ResultMessage } from '@renderer/results/components/resultFrame';
import { WAITING_FOR_SLOT_TEXT } from '@shared/operations';
import { isWriteResult, type SqlResult } from '@shared/providers/sql/sqlResult';
import { lazy, type ReactNode, Suspense, useEffect } from 'react';
import { ReadResult } from './providerReadResult';
import { ErrorBody } from './providerResultError';
import { Running, StateFrame } from './providerResultFrame';
import { WriteCard } from './providerWriteCard';
import { ResultStrip } from './resultStrip';

/**
 * A script's result view loads when a script's result first shows: the boot budget
 * has no room for a view a plain Run never draws.
 */
const ProviderScriptResult = lazy(() =>
  import('./providerScriptResult').then((m) => ({ default: m.ProviderScriptResult }))
);

/**
 * The result area of a PostgreSQL draft. It is the
 * MongoDB result viewer's shell: the spinner while a run is on, `Run a query to see results`, the
 * `Query Error` panel, and for a read the header (the row count, the time, the badges, the Table and
 * JSON switch, the `Result actions` menu, fullscreen, `Load more`), the grid or the JSON view, and
 * the pagination bar. One polite live region says the phase and the outcome. A script's
 * result has its own view (`providerScriptResult.tsx`).
 */

const UNAVAILABLE_TEXT = {
  version: 'A newer version of Monghoul saved this result, so it cannot be shown here.',
  invalid: 'The saved result cannot be read. Run the query to load it again.'
} as const;

const NOT_SAVED_TEXT = 'Results were not saved. Run the query to load them.';

/** What a stop the server did not confirm means. */
const CANCELLED_DETAIL: Record<string, string> = {
  'not-dispatched': 'The statement was not sent.',
  'client-disconnected': 'The server did not confirm the stop. Monghoul closed the connection.'
};

function cancelledText(outcome: {
  result: { cancellation?: { confirmation: string }; writeOutcome?: string };
}): string {
  const detail = CANCELLED_DETAIL[outcome.result.cancellation?.confirmation ?? ''];
  const base = detail ? `Query cancelled. ${detail}` : 'Query cancelled';
  // A write stopped after it went out rolled back before COMMIT.
  if (outcome.result.writeOutcome !== 'rolled-back') return base;
  return `${detail ? base : 'Query cancelled.'} Its changes were rolled back.`;
}

/**
 * What the live region says: the phase while a run is on, then the outcome once. A script says
 * its counts.
 */
function announcement(phase: RunPhase, outcome: ResultOutcome, scriptCounts: string): string {
  if (phase === 'waiting') return WAITING_FOR_SLOT_TEXT;
  if (phase === 'running') return 'Running';
  if (phase === 'committing') return 'Committing';
  if (phase === 'stopping') return 'Stopping';
  if ('result' in outcome && outcome.result.script) return `Script: ${scriptCounts}`;
  switch (outcome.kind) {
    case 'success':
      return statusParts(outcome.result).join(', ');
    case 'cancelled':
      return cancelledText(outcome);
    case 'notSaved':
      // A write's withheld rows: running it again is another write.
      return isWriteResult(outcome.result) ? WRITE_NOT_SAVED_TEXT : NOT_SAVED_TEXT;
    // An error has its own alert; the region says nothing more.
    default:
      return '';
  }
}

const rowText = (n: number) => n.toLocaleString('en-US');

/**
 * The strip over the last good window when a later one failed: which rows did not load and which
 * rows stay.
 */
function windowErrorText(
  failed: { rowOffset: number; resultLimit: number } | undefined,
  kept: SqlResult,
  message: string
): string {
  const lost = failed
    ? `Rows ${rowText(failed.rowOffset + 1)} to ${rowText(failed.rowOffset + failed.resultLimit)} did not load.`
    : 'The next rows did not load.';
  const shown = pagerOf(kept);
  const stay =
    shown && shown.rows > 0
      ? `Rows ${rowText(shown.rowOffset + 1)} to ${rowText(shown.rowOffset + shown.rows)} stay.`
      : 'The rows shown stay.';
  return `${lost} ${stay} ${message}`;
}

export function ProviderResultArea({
  api,
  tabFullscreenTarget = null
}: {
  api: ProviderQueryApi;
  /** The tab's overlay container, for tab fullscreen. */
  tabFullscreenTarget?: HTMLElement | null;
}) {
  const phase = useValue(api.phase);
  const refreshing = useValue(api.refreshing);
  const outcome = useValue(api.outcome);
  const link = useValue(api.errorLink);
  const startedAt = useValue(api.record)?.execution?.startedAt;
  const fullscreen = useValue(api.grid.fullscreen);
  const isScript = useValue(api.script.isScript);
  const scriptCounts = useValue(api.script.counts);
  const progress = useValue(api.script.progress);

  // Escape leaves window fullscreen, as on a query tab (the DOM read here, the rule in the grid).
  useEffect(() => {
    if (fullscreen !== 'window') return;
    const handler = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      const active = document.activeElement;
      api.grid.exitWindowFullscreen(
        active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement
      );
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [api, fullscreen]);

  return (
    <div
      // `--plan-ground` is the ground a plan of this tab paints, its sticky header too.
      className="h-full flex flex-col min-h-0 bg-background-secondary [--plan-ground:var(--color-background-secondary)] text-xs"
      data-testid="provider-result-area"
    >
      {/* One polite live region for the run and its outcome, with no elapsed time in it. */}
      <span className="sr-only" role="status" data-testid="result-announcement">
        {announcement(phase, outcome, scriptCounts)}
      </span>
      <div className="flex-1 min-h-0 relative">
        {/* The read after a commit runs under the shown grid: a thin line, no Running panel. */}
        {refreshing && (
          <div
            className="absolute top-0 inset-x-0 h-0.5 z-10 animate-pulse pointer-events-none"
            style={{ backgroundColor: 'var(--color-primary)' }}
            data-testid="result-refreshing"
          />
        )}
        {phase !== 'idle' && !refreshing ? (
          <StateFrame grid={api.grid} tabFullscreenTarget={tabFullscreenTarget}>
            <Running
              startedAt={startedAt}
              detail={phase === 'waiting' ? WAITING_FOR_SLOT_TEXT : progress}
            />
          </StateFrame>
        ) : isScript ? (
          <Suspense fallback={null}>
            <ProviderScriptResult
              api={api}
              outcome={outcome}
              tabFullscreenTarget={tabFullscreenTarget}
            />
          </Suspense>
        ) : (
          <OutcomeBody
            outcome={outcome}
            link={link}
            api={api}
            tabFullscreenTarget={tabFullscreenTarget}
          />
        )}
      </div>
    </div>
  );
}

function OutcomeBody({
  outcome,
  link,
  api,
  tabFullscreenTarget
}: {
  outcome: ResultOutcome;
  link: ErrorLink | null;
  api: ProviderQueryApi;
  tabFullscreenTarget: HTMLElement | null;
}) {
  if (outcome.kind === 'success') {
    const read = (
      <ReadResult api={api} result={outcome.result} tabFullscreenTarget={tabFullscreenTarget} />
    );
    if (!outcome.windowError) return read;
    // A later window failed: the last good window stays, with the error above it.
    return (
      <div className="flex flex-col h-full min-h-0">
        <ResultStrip tone="error" role="alert" data-testid="window-error">
          {windowErrorText(outcome.failedWindow, outcome.result, outcome.windowError.message)}
        </ResultStrip>
        <div className="flex-1 min-h-0">{read}</div>
      </div>
    );
  }
  // A restored write keeps its outcome and count; only its returned rows are gone.
  if (outcome.kind === 'notSaved' && isWriteResult(outcome.result)) {
    const { result } = outcome;
    return (
      <WriteCard
        api={api}
        result={result}
        command={result.command ?? 'Write'}
        affected={result.countUnavailable ? null : (result.affectedRows ?? null)}
        tabFullscreenTarget={tabFullscreenTarget}
        restored
      />
    );
  }
  let body: ReactNode;
  switch (outcome.kind) {
    case 'never':
      body = <ResultMessage data-testid="result-never-run">{NOT_RUN_TEXT}</ResultMessage>;
      break;
    case 'unavailable':
      body = <ResultMessage>{UNAVAILABLE_TEXT[outcome.reason]}</ResultMessage>;
      break;
    case 'notSaved':
      body = <ResultMessage data-testid="result-not-saved">{NOT_SAVED_TEXT}</ResultMessage>;
      break;
    case 'cancelled':
      body = <ResultMessage data-testid="result-cancelled">{cancelledText(outcome)}</ResultMessage>;
      break;
    default:
      body = <ErrorBody outcome={outcome} link={link} api={api} />;
  }
  return (
    <StateFrame grid={api.grid} tabFullscreenTarget={tabFullscreenTarget}>
      {body}
    </StateFrame>
  );
}
