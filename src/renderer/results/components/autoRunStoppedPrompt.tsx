/**
 * The Run prompt of a stopped auto-run. An auto-run on open stops before the first command that
 * can change data, and the result says so. The prompt shows that text with a Run button, which
 * runs the tab as the toolbar's Run does: the write confirm still asks for a protected scope.
 */
import { Button } from '@renderer/primitives/form/button';

export function AutoRunStoppedPrompt({
  message,
  onRun
}: {
  message: string;
  onRun: () => void;
}): React.JSX.Element {
  return (
    <div
      data-testid="auto-run-stopped"
      role="status"
      className="flex flex-col items-center justify-center gap-3 h-full px-4 text-center text-12"
      style={{ color: 'var(--color-foreground-secondary)' }}
    >
      <p className="max-w-md">{message}</p>
      <Button size="sm" variant="primary" onClick={onRun} data-testid="auto-run-stopped-run">
        Run
      </Button>
    </div>
  );
}
