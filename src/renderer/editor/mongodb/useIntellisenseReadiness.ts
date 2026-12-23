/** Puts the schema types into Monaco's TypeScript worker, and says when the worker has read them. */
import type { monaco } from '@renderer/editor/monacoSetup';
import { typescript } from 'monaco-editor';
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getCachedSchemaTypes, hasCachedSchemaTypes } from './schemaTypes';
import type { DbSchema } from './types';

/** `hidden` once the worker was ready for a moment, and when the types were there from the start. */
export type IntellisenseReadiness = 'loading' | 'ready' | 'hidden';

export function useIntellisenseReadiness({
  dbSchemas,
  editorRef,
  timerRef
}: {
  dbSchemas: DbSchema[];
  editorRef: RefObject<import('monaco-editor').editor.IStandaloneCodeEditor | null>;
  /** The next check, or the end of `ready`. The editor clears it when it unmounts. */
  timerRef: RefObject<ReturnType<typeof setTimeout> | null>;
}): { status: IntellisenseReadiness; checkReady: () => Promise<void> } {
  const schemaLibDisposable = useRef<monaco.IDisposable | null>(null);
  // IntelliSense readiness tracking — start as 'hidden' if types are already cached
  // (e.g. tab moved between panels, editor remounted with same schemas).
  // Check module-level cache directly — dbSchemas prop may still be [] on initial render.
  const [status, setStatus] = useState<IntellisenseReadiness>(
    hasCachedSchemaTypes() ? 'hidden' : 'loading'
  );
  const retryRef = useRef(0);

  // Generate schema types string — use module-level cache so all editors
  // with the same schemas share one computed string instead of each recomputing.
  // The cache derives its own key (`schemaTypes.ts`) from all the generator reads;
  // a key of top-level field names and types alone would keep the old types after
  // a re-analysis at a new sample size.
  const schemaTypesString = useMemo(() => getCachedSchemaTypes(dbSchemas), [dbSchemas]);

  // Ping the TS worker to check if IntelliSense is ready (types fully processed)
  const checkReady = useCallback(async () => {
    const MAX_RETRIES = 20; // ~6 seconds max
    const editor = editorRef.current;
    if (!editor?.getModel()) {
      if (retryRef.current < MAX_RETRIES) {
        retryRef.current++;
        timerRef.current = setTimeout(checkReady, 300);
      } else {
        setStatus('hidden');
      }
      return;
    }
    const model = editor.getModel()!;
    try {
      // `typescript` is a TOP-LEVEL export of `monaco-editor`, not a member of the
      // `languages` namespace. `monaco.languages.typescript` has no runtime value at all,
      // so a read through it throws on the first line and the badge never says "ready".
      // See `editor/monacoSetup.ts` for the same accessor.
      const getWorker = await typescript.getTypeScriptWorker();
      const client = await getWorker(model.uri);
      await client.getSemanticDiagnostics(model.uri.toString());
      retryRef.current = 0;
      setStatus('ready');
      timerRef.current = setTimeout(() => setStatus('hidden'), 2000);
    } catch {
      if (retryRef.current < MAX_RETRIES) {
        retryRef.current++;
        timerRef.current = setTimeout(checkReady, 300);
      } else {
        setStatus('hidden');
      }
    }
  }, [editorRef, timerRef]);

  /*
   * Update schema types when they change.
   *
   * No readiness wait: `monacoSetup` does its work at module scope and the query editor
   * imports it, so Monaco is configured before any effect here can run.
   */
  // biome-ignore lint/correctness/useExhaustiveDependencies: `status` is READ as a guard ("a remount with the same cached types — skip"), not tracked. Tracking it would re-push the extra lib into Monaco every time the readiness poll moved the status, which is the blinking this guard exists to stop.
  useEffect(() => {
    try {
      // Always add schema types (includes db declaration)
      // addExtraLib with the same filename replaces the previous content
      schemaLibDisposable.current = typescript.typescriptDefaults.addExtraLib(
        schemaTypesString,
        'ts:filename/schema-types.d.ts'
      );
    } catch (error) {
      // Silently handle errors to prevent editor blinking
      console.warn('Failed to update schema types:', error);
    }
    // Re-check IntelliSense readiness when schema types change
    // Skip entirely if this is a remount with the same cached types (tab moved between panels)
    if (status === 'hidden') return;
    retryRef.current = 0;
    if (timerRef.current) clearTimeout(timerRef.current);
    setStatus('loading');
    checkReady();
  }, [schemaTypesString, checkReady]);

  return { status, checkReady };
}
