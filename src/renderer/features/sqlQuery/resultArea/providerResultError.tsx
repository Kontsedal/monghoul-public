import { InlineError } from '@renderer/components/errorBoundary';
import type {
  ErrorLink,
  ProviderQueryApi
} from '@renderer/features/sqlQuery/providerQuery.controller';
import {
  errorBadgeOf,
  errorTitleOf,
  type ResultOutcome
} from '@renderer/features/sqlQuery/resultArea/providerQuery.result';
import { Button } from '@renderer/primitives/form/button';
import { focusIsLost } from '@renderer/results/components/header/resultWindowBar';
import { isWriteResult } from '@shared/providers/sql/sqlResult';
import { SCRIPT_WRITE_UNKNOWN } from '@shared/providers/sql/sqlScript';
import { useCallback, useState } from 'react';

/**
 * An error, a timeout or an interrupted read in MongoDB's `Query Error` panel: the
 * code and SQLSTATE in its pill, Copy, the message, then the detail, the hint, the error's place and
 * Retry.
 */
export function ErrorBody({
  outcome,
  link,
  api
}: {
  outcome: Extract<ResultOutcome, { error: unknown }>;
  link: ErrorLink | null;
  api: ProviderQueryApi;
}) {
  const [showExecuted, setShowExecuted] = useState(false);
  const { error } = outcome;
  const title = errorTitleOf(outcome);
  const write = isWriteResult(outcome.result);
  // An unknown outcome is no database error: its title says it, so no code pill repeats it.
  // A script the app's stop interrupted while it could write is an unknown write too:
  // no Retry, which could repeat a committed write.
  const unknownWrite = outcome.kind === 'unknown' || error.code === SCRIPT_WRITE_UNKNOWN;
  const code = outcome.kind === 'unknown' ? undefined : errorBadgeOf(error);
  // A window read that failed with no earlier window to keep: the bar is gone, so the focus it
  // had goes to Retry, once, when the panel mounts (a stable callback ref).
  const take = api.grid.windowFocus.take;
  const focusRetry = useCallback(
    (panel: HTMLDivElement | null) => {
      if (!panel || !take() || !focusIsLost(panel)) return;
      panel.querySelector<HTMLElement>('[data-testid="error-retry"]')?.focus();
    },
    [take]
  );
  return (
    <div className="flex flex-col h-full" role="alert" ref={focusRetry} data-testid="result-error">
      <div className="flex-1 min-h-0">
        <InlineError
          error={error.message}
          title={title}
          badge={code}
          onCopy={api.copyError}
          // An unknown outcome's text is the app's own advice, read as prose.
          prose={outcome.kind === 'unknown'}
          // A write that may have committed is no failure: the warning tone, as Redis's,
          // also for a script the stop interrupted while it could write.
          tone={unknownWrite ? 'warning' : 'error'}
        >
          {error.detail && (
            <p className="m-0 mt-2 text-12 whitespace-pre-wrap break-words text-foreground-secondary">
              Detail: {error.detail}
            </p>
          )}
          {error.hint && (
            <p className="m-0 mt-1 text-12 whitespace-pre-wrap break-words text-foreground-secondary">
              Hint: {error.hint}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2 mt-3">
            {link?.kind === 'source' && (
              <Button
                variant="secondary"
                size="xs"
                onClick={api.goToError}
                data-testid="error-go-to"
              >
                Show in query
              </Button>
            )}
            {link?.kind === 'executed' && (
              <Button
                variant="secondary"
                size="xs"
                aria-expanded={showExecuted}
                onClick={() => setShowExecuted((open) => !open)}
                data-testid="error-show-executed"
              >
                {showExecuted ? 'Hide the query that ran' : 'Show the query that ran'}
              </Button>
            )}
            {/* A write that may have committed is never run again from here:
                it offers a read draft to check the database and its SQL. */}
            {unknownWrite ? (
              <>
                <Button
                  variant="secondary"
                  size="xs"
                  onClick={() => void api.inspectDatabase()}
                  data-testid="error-inspect-database"
                >
                  Inspect database
                </Button>
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={api.copySql}
                  data-testid="error-copy-sql"
                >
                  Copy SQL
                </Button>
              </>
            ) : (
              <Button variant="secondary" size="xs" onClick={api.retry} data-testid="error-retry">
                {/* A write that did not commit runs again as a new write, with a new ID. */}
                {write ? 'Review and run again' : 'Retry'}
              </Button>
            )}
          </div>
          {link?.kind === 'executed' && showExecuted && <ExecutedText link={link} />}
        </InlineError>
      </div>
    </div>
  );
}

/** The text the run sent, read only, with the error's place marked. */
function ExecutedText({ link }: { link: Extract<ErrorLink, { kind: 'executed' }> }) {
  const at = Math.min(link.position, link.text.length);
  // The character at the place, or an empty mark at the end of the text.
  const end = at < link.text.length ? at + (link.text.codePointAt(at)! > 0xffff ? 2 : 1) : at;
  return (
    <pre
      className="m-0 mt-2 max-h-40 overflow-auto rounded border border-[var(--color-border)] p-2 font-mono whitespace-pre-wrap break-words"
      data-testid="error-executed-text"
    >
      {link.text.slice(0, at)}
      <mark className="bg-[var(--color-error)] text-[var(--color-action-text)]">
        {link.text.slice(at, end) || ' '}
      </mark>
      {link.text.slice(end)}
    </pre>
  );
}
