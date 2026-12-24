// `editor/lazy`, not the `@renderer/editor` barrel: the barrel side-effect imports every
// editor, so one value import of it puts monaco (4339 KB) in this chunk. See `editor/lazy.tsx`.
import { LazyMonacoViewer } from '@renderer/editor/lazy';

export interface JSONViewerViewProps {
  content: string;
  language?: string;
}

/**
 * The presentational half of the JSON/code viewer tab. Formats JSON and hands the text to
 * `MonacoViewer`. The editor stays view-side, since the carve-out is about editor state, not a
 * read-only preview that happens to render an editor. Its `content`/`language` come from the olas
 * `tab.get` record (see `index.tsx`).
 *
 * It has no `TabToolbar`, because the tab has no controls: the tab strip already shows the title
 * and the type mark.
 */
export const JSONViewerView = ({ content, language = 'json' }: JSONViewerViewProps) => {
  // Try to format JSON content
  let formattedContent = content;
  if (language === 'json') {
    try {
      const parsed = JSON.parse(content);
      formattedContent = JSON.stringify(parsed, null, 2);
    } catch {
      // Keep original content if not valid JSON
    }
  }

  // Map language to MonacoViewer accepted types
  const monacoLanguage =
    language === 'json' || language === 'javascript' || language === 'typescript'
      ? language
      : 'json';

  return (
    <div className="h-full flex flex-col bg-background-secondary">
      <div className="flex-1 overflow-hidden">
        <LazyMonacoViewer value={formattedContent} language={monacoLanguage} readOnly={true} />
      </div>
    </div>
  );
};
