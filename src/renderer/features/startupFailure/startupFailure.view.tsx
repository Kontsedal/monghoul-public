import type { StartupFailureText } from '@renderer/features/startupFailure/startupFailure.helpers';
import { Button } from '@renderer/primitives/form/button';
import { MdErrorOutline, MdFolderOpen } from 'react-icons/md';

/** A step's text, with each name in backticks shown as code. */
function StepText({ text }: { text: string }) {
  return (
    <>
      {text.split('`').map((part, index) =>
        index % 2 === 1 ? (
          <code key={index} className="font-mono text-12 wrap-anywhere text-foreground">
            {part}
          </code>
        ) : (
          part
        )
      )}
    </>
  );
}

/**
 * The blocking screen when startup stops: the reason, the data folder
 * with a way to open it, the backup, and the restore steps. It replaces the whole window, because
 * there is no app behind it. The user quits by closing the window.
 */
export function StartupFailureView({
  text,
  onOpenFolder
}: {
  text: StartupFailureText;
  /** Absent outside the desktop app, where there is no folder to open. */
  onOpenFolder?: () => void;
}) {
  return (
    <div
      role="alert"
      data-testid="startup-failure"
      className="fixed inset-0 overflow-auto bg-background text-foreground"
    >
      <div className="mx-auto flex max-w-[560px] flex-col gap-4 px-4 py-10 text-13 leading-relaxed">
        <h1 className="flex items-center gap-2 text-base font-semibold">
          <MdErrorOutline aria-hidden="true" className="size-5 shrink-0 text-error" />
          {text.title}
        </h1>
        <div className="flex flex-col gap-1">
          <p className="break-words">{text.message}</p>
          {text.note !== null && <p className="text-foreground-secondary">{text.note}</p>}
        </div>

        {(text.dataDir !== null || text.backupFile !== null) && (
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-2">
            {text.dataDir !== null && (
              <>
                <dt className="text-foreground-secondary">Data folder</dt>
                <dd className="flex min-w-0 flex-col items-start gap-2">
                  <code className="font-mono text-12 wrap-anywhere" title={text.dataDir}>
                    {text.dataDir}
                  </code>
                  {onOpenFolder && (
                    <Button variant="secondary" onClick={onOpenFolder}>
                      <MdFolderOpen aria-hidden="true" />
                      Open data folder
                    </Button>
                  )}
                </dd>
              </>
            )}
            {text.backupFile !== null && (
              <>
                <dt className="text-foreground-secondary">Backup</dt>
                <dd className="min-w-0">
                  <code className="font-mono text-12 wrap-anywhere" title={text.backupFile}>
                    {text.backupFile}
                  </code>
                </dd>
              </>
            )}
          </dl>
        )}

        {text.retry !== null && <p>{text.retry}</p>}
        {text.restore !== null && (
          <div className="flex flex-col gap-1">
            <p>{text.restore.lead}</p>
            {text.restore.steps.length > 0 && (
              <ol className="list-decimal flex flex-col gap-1 pl-6">
                {text.restore.steps.map((step) => (
                  <li key={step}>
                    <StepText text={step} />
                  </li>
                ))}
              </ol>
            )}
            {text.restore.leftOut !== null && (
              <p className="text-foreground-secondary">{text.restore.leftOut}</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
