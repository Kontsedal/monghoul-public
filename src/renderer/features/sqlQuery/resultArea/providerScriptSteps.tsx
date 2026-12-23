import { useValue } from '@kontsedal/olas-react';
import type { ScriptStepRow } from '@renderer/features/sqlQuery/resultArea/providerQuery.result';
import type { ProviderScript } from '@renderer/features/sqlQuery/resultArea/providerQuery.script';
import { Button } from '@renderer/primitives/form/button';

/**
 * The Statements tab of a script's result: one line per statement with its
 * command, how it ended, its rows, its time and its message. It reads `script.steps`, so it works
 * for a failed script too, which has no summary table. "Show in query" selects the statement while
 * the draft is unchanged; "Open result" goes to the statement's kept grid.
 */

const STATUS: Record<ScriptStepRow['status'], { text: string; color: string }> = {
  success: { text: 'Succeeded', color: 'var(--color-foreground-secondary)' },
  error: { text: 'Failed', color: 'var(--color-error)' },
  cancelled: { text: 'Stopped', color: 'var(--color-warning)' },
  unknown: { text: 'Outcome unknown', color: 'var(--color-warning)' },
  skipped: { text: 'Skipped', color: 'var(--color-foreground-tertiary)' },
  // It ran in the script's one transaction, which did not commit.
  'rolled-back': { text: 'Rolled back', color: 'var(--color-warning)' }
};

const HEAD = 'px-2 py-1 text-left font-medium whitespace-nowrap text-foreground-tertiary';
const CELL = 'px-2 py-1 align-top';

export function ProviderScriptSteps({ script }: { script: ProviderScript }) {
  const steps = useValue(script.steps);
  const linkable = useValue(script.linkable);
  return (
    <div className="h-full min-h-0 overflow-auto" data-testid="script-steps">
      <table className="w-full border-collapse text-11">
        <thead className="sticky top-0 bg-background-secondary">
          <tr className="border-b border-border">
            <th className={HEAD}>#</th>
            <th className={HEAD}>Statement</th>
            <th className={HEAD}>Status</th>
            <th className={`${HEAD} text-right`}>Rows</th>
            <th className={`${HEAD} text-right`}>Time</th>
            <th className={HEAD}>Message</th>
            <th className={HEAD}>
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {steps.map((step) => (
            <tr
              key={step.index}
              className="border-b border-border"
              data-testid={`script-step-${step.index}`}
            >
              <td className={`${CELL} tabular-nums text-foreground-tertiary`}>{step.index + 1}</td>
              <td className={`${CELL} font-mono whitespace-nowrap`}>{step.command}</td>
              <td
                className={`${CELL} whitespace-nowrap font-medium`}
                style={{ color: STATUS[step.status].color }}
              >
                {STATUS[step.status].text}
              </td>
              <td className={`${CELL} text-right tabular-nums whitespace-nowrap`}>
                {step.rows ?? ''}
                {step.gridNotKept && (
                  <span
                    className="ml-1 text-foreground-tertiary"
                    title="The script keeps at most 20 grids and 8 MiB of rows; run this statement alone to see its rows"
                  >
                    (grid not kept)
                  </span>
                )}
              </td>
              <td className={`${CELL} text-right tabular-nums whitespace-nowrap`}>
                {step.status === 'skipped' ? '' : `${step.executionTimeMs} ms`}
              </td>
              <td className={`${CELL} min-w-40 whitespace-pre-wrap break-words`}>
                {step.message ?? ''}
              </td>
              {/* No top padding: the buttons are taller than a line of text, so their centre
                  lines up with the row's first line. */}
              <td className="px-2 py-0 align-top whitespace-nowrap text-right">
                {step.kept !== undefined && (
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => script.selectTab(`result:${step.kept}`)}
                    data-testid={`script-step-open-${step.index}`}
                  >
                    Open result
                  </Button>
                )}
                {linkable && (
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => script.goToStep(step.index)}
                    data-testid={`script-step-show-${step.index}`}
                  >
                    Show in query
                  </Button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
