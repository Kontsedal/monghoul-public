// `editor/lazy`, not the `@renderer/editor` barrel: the barrel side-effect imports every
// editor, so one value import of it puts monaco (4339 KB) in this chunk. See `editor/lazy.tsx`.
import { LazyMonacoViewer } from '@renderer/editor/lazy';
import { useMemo } from 'react';

export interface JSONViewerProps {
  value: string;
  height?: string | number;
  className?: string;
}

/** A read-only JSON viewer on Monaco: syntax highlighting and code folding. */
export const JSONViewer = ({
  value,
  height = '100%',
  className
}: JSONViewerProps): React.JSX.Element => {
  // Format JSON content for better readability
  const formattedValue = useMemo(() => {
    try {
      const parsed = JSON.parse(value);
      return JSON.stringify(parsed, null, 2);
    } catch {
      // Not valid JSON: shown as it is.
      return value;
    }
  }, [value]);

  return (
    <LazyMonacoViewer
      value={formattedValue}
      language="json"
      readOnly={true}
      height={height}
      className={className}
    />
  );
};
