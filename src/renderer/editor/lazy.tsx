/**
 * Every Monaco surface behind a dynamic import: the one seam between a feature and the 6 MB of
 * editor (`.wiki/decisions/boot-critical-path.md`). A static import would put it in the importer's
 * chunk, so a query tab's table could not paint until it arrived. One module for all four
 * components means a feature renders an editor by importing a component.
 *
 * Each Suspense fallback is an empty rectangle in the editor's colour at the editor's size, so
 * nothing jumps when the chunk arrives. The `import type` lines are erased, so the props stay in
 * step with the real components without a static edge.
 */
import type { ComponentProps } from 'react';
import { lazy, Suspense } from 'react';
import type { CodePreviewPanel } from './codePreviewPanel';
import type { MonacoViewerProps } from './monacoViewer';
import type { Editor } from './mongodb/queryEditor';
import type { StageEditor } from './mongodb/stageEditor';
import type { RedisEditorProps } from './redis/redisEditor';
import type { SqlEditorProps } from './sql/sqlEditor';

const MonacoViewerLazy = lazy(() =>
  import('./monacoViewer').then((m) => ({ default: m.MonacoViewer }))
);

const EditorLazy = lazy(() => import('./mongodb/queryEditor').then((m) => ({ default: m.Editor })));

/** A PostgreSQL draft's editor. */
const SqlEditorLazy = lazy(() => import('./sql/sqlEditor').then((m) => ({ default: m.SqlEditor })));

const RedisEditorLazy = lazy(() =>
  import('./redis/redisEditor').then((m) => ({ default: m.RedisEditor }))
);

const StageEditorLazy = lazy(() =>
  import('./mongodb/stageEditor').then((m) => ({ default: m.StageEditor }))
);

const CodePreviewPanelLazy = lazy(() =>
  import('./codePreviewPanel').then((m) => ({ default: m.CodePreviewPanel }))
);

/** `MonacoViewer`'s not-ready placeholder, so the hand-off from fallback to editor is invisible. */
function ViewerPlaceholder({
  height = '100%',
  className
}: {
  height?: string | number;
  className?: string;
}): React.JSX.Element {
  return (
    <div
      className={className}
      style={{
        height,
        width: '100%',
        backgroundColor: 'var(--color-background)',
        borderRadius: '4px'
      }}
    />
  );
}

/** `Editor`'s own not-ready placeholder — no border radius, fills its pane. */
function EditorPlaceholder(): React.JSX.Element {
  return (
    <div style={{ height: '100%', width: '100%', backgroundColor: 'var(--color-background)' }} />
  );
}

/**
 * `StageEditor`'s own not-ready placeholder, at the stage's height and with no box, as the editor
 * has none. The `80` default is `StageEditor`'s own, repeated so an omitted `height` reserves the
 * same space here as it will there.
 */
function StagePlaceholder({ height = 80 }: { height?: number }): React.JSX.Element {
  return <div style={{ minHeight: `${height}px` }} />;
}

export function LazyMonacoViewer(props: MonacoViewerProps): React.JSX.Element {
  return (
    <Suspense fallback={<ViewerPlaceholder height={props.height} className={props.className} />}>
      <MonacoViewerLazy {...props} />
    </Suspense>
  );
}

export function LazyEditor(props: ComponentProps<typeof Editor>): React.JSX.Element {
  return (
    <Suspense fallback={<EditorPlaceholder />}>
      <EditorLazy {...props} />
    </Suspense>
  );
}

export function LazySqlEditor(props: SqlEditorProps): React.JSX.Element {
  return (
    <Suspense fallback={<EditorPlaceholder />}>
      <SqlEditorLazy {...props} />
    </Suspense>
  );
}

export function LazyRedisEditor(props: RedisEditorProps): React.JSX.Element {
  return (
    <Suspense fallback={<EditorPlaceholder />}>
      <RedisEditorLazy {...props} />
    </Suspense>
  );
}

export function LazyStageEditor(props: ComponentProps<typeof StageEditor>): React.JSX.Element {
  return (
    <Suspense fallback={<StagePlaceholder height={props.height} />}>
      <StageEditorLazy {...props} />
    </Suspense>
  );
}

export function LazyCodePreviewPanel(
  props: ComponentProps<typeof CodePreviewPanel>
): React.JSX.Element {
  return (
    <Suspense fallback={<ViewerPlaceholder />}>
      <CodePreviewPanelLazy {...props} />
    </Suspense>
  );
}

/**
 * Start loading Monaco without rendering it. `app.tsx` calls this so the download overlaps the
 * `workspace.getShell` round trip. Idempotent; `lazy()` shares the module registry entry, so a
 * later render finds it cached.
 */
export function warmEditorChunks(): void {
  // Swallowed: a warm that fails must be a no-op, and these are floating promises with no
  // boundary above them. The real render goes through the wrappers above, which have both.
  void import('./mongodb/queryEditor').catch(() => {});
  void import('./monacoViewer').catch(() => {});
  // The other two are small and share the Monaco chunk the first two already fetch, so warming
  // them costs a module evaluation and saves the aggregation builder a Suspense frame.
  void import('./mongodb/stageEditor').catch(() => {});
  void import('./codePreviewPanel').catch(() => {});
}
