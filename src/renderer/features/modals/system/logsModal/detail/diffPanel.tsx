/**
 * The Logs modal's side-by-side query diff, in its own module so Monaco (`DiffEditor`,
 * `useMonacoEditor`, about 4.2 MB) stays off the boot path: the view is in the modal catalog that
 * `app.tsx` installs, and a hook cannot be wrapped in `lazy()` at the usage site.
 * `logsModal.view.tsx` renders it only in diff mode, so the import happens only when two logs are
 * compared.
 */
import { DiffEditor } from '@monaco-editor/react';
import { useMonacoEditor } from '@renderer/editor/useMonacoEditor';
import {
  activityTarget,
  isSqlProvider
} from '@renderer/features/modals/system/logsModal/logsModal.helpers';
import type { ActivityDetail } from '@renderer/features/modals/system/logsModal/logsModal.types';
import { formatDateTime } from '@renderer/utils/formatters';
import { MdCompareArrows } from 'react-icons/md';

/** Where a side ran and when: `Production · shop.orders · 8/30/2026, 12:13:30 PM`. */
function sideLabel(detail: ActivityDetail): string {
  const { connectionName, database, collection } = activityTarget(detail.activity);
  const namespace = [database, collection].filter(Boolean).join('.');
  const started = new Date(detail.activity.startedAt);
  const when = Number.isNaN(started.getTime()) ? '' : formatDateTime(detail.activity.startedAt);
  return [connectionName || 'Unknown', namespace, when].filter(Boolean).join(' · ');
}

/**
 * A side's language and its text: a SQL request reads as SQL, as in the detail view. Each side
 * has its own, so a MongoDB run beside a SQL one reads right on both sides.
 */
function sideCode(detail: ActivityDetail): { language: 'sql' | 'javascript'; text: string } {
  const sql = isSqlProvider(detail.request?.providerId ?? detail.activity.providerId);
  // The full stored request of the side (the list row has only its start).
  const text = detail.request?.text || (sql ? '-- No query code' : '// No query code');
  return { language: sql ? 'sql' : 'javascript', text };
}

export function DiffPanel({
  diffLogA,
  diffLogB,
  diffLogIds,
  isReady
}: {
  diffLogA: ActivityDetail | undefined;
  diffLogB: ActivityDetail | undefined;
  diffLogIds: [string | null, string | null];
  isReady: boolean;
}) {
  const { themeId, fontOptions, beforeMount } = useMonacoEditor({ fontSize: 12 });

  if (!isReady) {
    return (
      <div
        className="flex-1 flex items-center justify-center text-xs"
        style={{ color: 'var(--color-foreground-tertiary)' }}
      >
        {!diffLogIds[0] ? 'Select two logs to compare' : 'Select a second log to compare'}
      </div>
    );
  }

  if (!diffLogA || !diffLogB) {
    return (
      <div
        className="flex-1 flex items-center justify-center text-xs animate-pulse"
        style={{ color: 'var(--color-foreground-tertiary)' }}
      >
        Loading comparison...
      </div>
    );
  }

  const codeA = sideCode(diffLogA);
  const codeB = sideCode(diffLogB);

  return (
    <div className="flex flex-col h-full min-h-0">
      <div
        className="px-4 py-2 border-b shrink-0 flex items-center gap-4 text-11"
        style={{
          borderColor: 'var(--color-border)',
          color: 'var(--color-foreground-tertiary)'
        }}
      >
        {/* Each side names its time too. Two runs of one query have the same connection and
            namespace, so without it the two labels could read the same. */}
        <span>
          <strong style={{ color: 'var(--color-info)' }}>A:</strong> {sideLabel(diffLogA)}
        </span>
        <MdCompareArrows size={14} />
        <span>
          <strong style={{ color: 'var(--color-info)' }}>B:</strong> {sideLabel(diffLogB)}
        </span>
      </div>
      <div className="flex-1 min-h-0">
        <DiffEditor
          original={codeA.text}
          modified={codeB.text}
          originalLanguage={codeA.language}
          modifiedLanguage={codeB.language}
          theme={themeId}
          beforeMount={beforeMount}
          height="100%"
          loading={null}
          options={{
            readOnly: true,
            renderSideBySide: true,
            minimap: { enabled: false },
            scrollBeyondLastLine: false,
            wordWrap: 'off',
            lineNumbers: 'on',
            padding: { top: 8, bottom: 8 },
            ...fontOptions
          }}
        />
      </div>
    </div>
  );
}
