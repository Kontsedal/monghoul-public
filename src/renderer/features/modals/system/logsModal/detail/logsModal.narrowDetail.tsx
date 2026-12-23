import type { LogsModalController } from '@renderer/features/modals/system/logsModal/logsModal.types';
import { Button } from '@renderer/primitives/form/button';
import { MdArrowBack } from 'react-icons/md';
import { LogsDetailPanel } from './logsModal.detail';

/** The narrow layout's detail: it takes the list's place, with a Back over it. */
export function NarrowLogDetail({
  ctrl,
  detailRef
}: {
  ctrl: LogsModalController;
  detailRef: React.RefObject<HTMLDivElement | null>;
}) {
  const { diff, layout } = ctrl;
  return (
    <div
      ref={detailRef}
      className="flex-1 flex flex-col min-h-0 min-w-0"
      data-testid="logs-narrow-detail"
    >
      <div
        className="shrink-0 px-2 py-1.5 border-b flex flex-wrap items-center gap-x-2 gap-y-0.5"
        style={{ borderBottomColor: 'var(--color-border)' }}
      >
        {/* The detail's summary below names the type, so this row says only Back. In compare
        mode Back keeps side A and goes back to the list to pick another B. */}
        <Button
          variant="ghost"
          size="xs"
          onClick={diff.mode ? diff.changeSecondSide : layout.handleBack}
          data-testid="logs-narrow-back"
        >
          <MdArrowBack size={13} />
          Back
        </Button>
        {diff.mode && (
          <>
            <span className="flex-1" />
            <Button variant="ghost" size="xs" onClick={diff.exitDiffMode}>
              Exit comparison
            </Button>
          </>
        )}
      </div>
      <LogsDetailPanel ctrl={ctrl} />
    </div>
  );
}
