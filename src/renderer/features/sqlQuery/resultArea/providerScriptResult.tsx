import { useValue } from '@kontsedal/olas-react';
import type { ProviderQueryApi } from '@renderer/features/sqlQuery/providerQuery.controller';
import type { ResultOutcome } from '@renderer/features/sqlQuery/resultArea/providerQuery.result';
import { Button } from '@renderer/primitives/form/button';
import { ModalTabBar } from '@renderer/primitives/modal/modalTabBar';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { SCRIPT_WRITE_UNKNOWN } from '@shared/providers/sql/sqlScript';
import { ReadResult } from './providerReadResult';
import { Badge } from './providerResultFrame';
import { ProviderScriptSteps } from './providerScriptSteps';
import { ResultStrip } from './resultStrip';

/**
 * The result of a Run script: a bar with the tabs (Statements, then each
 * kept grid), the counts and Previous result, a line for a script that did not succeed, and the
 * active tab under it. A kept grid is the draft's own grid, read only.
 */
export function ProviderScriptResult({
  api,
  outcome,
  tabFullscreenTarget
}: {
  api: ProviderQueryApi;
  outcome: ResultOutcome;
  tabFullscreenTarget: HTMLElement | null;
}) {
  const { script } = api;
  const tabs = useValue(script.tabs);
  const activeTab = useValue(script.activeTab);
  const shown = useValue(script.shown);
  const counts = useValue(script.counts);
  const previous = useValue(api.previous);
  return (
    <div className="flex flex-col h-full min-h-0" data-testid="script-result">
      <div
        className="shrink-0 flex items-center gap-2 px-2 py-1 border-b min-w-0"
        style={{
          backgroundColor: 'var(--color-section-resultViewer-headerBackground)',
          borderColor: 'var(--color-section-resultViewer-headerBorder)'
        }}
      >
        <ModalTabBar
          size="compact"
          ariaLabel="Script results"
          tabs={tabs.map((tab) => ({
            key: tab.id,
            label: tab.label,
            title: tab.title,
            testId: `script-tab-${tab.id}`
          }))}
          activeTab={activeTab}
          onTabChange={(tab) => script.selectTab(tab)}
        />
        <span
          className="ml-auto min-w-0 truncate text-10 text-foreground-secondary"
          title={counts}
          data-testid="script-counts"
        >
          {counts}
        </span>
        {previous && (
          <Badge
            title="The query changed since this result; run it again for a current one"
            data-testid="previous-result"
          >
            Previous result
          </Badge>
        )}
      </div>
      <ScriptEnd api={api} outcome={outcome} />
      <div className="flex-1 min-h-0">
        {shown ? (
          <ReadResult api={api} result={shown} tabFullscreenTarget={tabFullscreenTarget} readOnly />
        ) : (
          <ProviderScriptSteps script={script} />
        )}
      </div>
    </div>
  );
}

/**
 * How a script that did not succeed ended: the first failed statement's message, or the stop. A
 * write whose commit is not known offers Inspect database and Copy SQL, never a run again.
 */
function ScriptEnd({ api, outcome }: { api: ProviderQueryApi; outcome: ResultOutcome }) {
  if (outcome.kind === 'success') return null;
  const error = 'error' in outcome ? outcome.error : undefined;
  const unknown = error?.code === SCRIPT_WRITE_UNKNOWN;
  const text =
    outcome.kind === 'cancelled'
      ? 'The script was stopped. The statements after the stop did not run.'
      : outcome.kind === 'notSaved'
        ? notSavedText(outcome.result)
        : (error?.message ?? 'The script failed.');
  return (
    <ResultStrip
      tone={error ? 'error' : 'plain'}
      role={error ? 'alert' : 'status'}
      data-testid="script-end"
      actions={
        unknown ? (
          <>
            <Button
              variant="secondary"
              size="2xs"
              onClick={() => void api.inspectDatabase()}
              data-testid="error-inspect-database"
            >
              Inspect database
            </Button>
            <Button variant="ghost" size="2xs" onClick={api.copySql} data-testid="error-copy-sql">
              Copy SQL
            </Button>
          </>
        ) : (
          <Button variant="ghost" size="2xs" onClick={api.retry} data-testid="script-retry">
            Run script again
          </Button>
        )
      }
    >
      <span className="min-w-0 whitespace-pre-wrap break-words">{text}</span>
    </ResultStrip>
  );
}

/**
 * A script whose grids stayed off disk, read after a restart. A run again repeats its writes, so
 * a script that wrote says that, not "load them".
 */
function notSavedText(result: SqlResult): string {
  const wrote = result.script?.steps.some(
    (step) => step.writeOutcome === 'committed' || step.writeOutcome === 'unknown'
  );
  return wrote
    ? 'The grids of this script were not saved. Running it again also runs its writes again.'
    : 'The grids of this script were not saved. Run it again to load them.';
}
