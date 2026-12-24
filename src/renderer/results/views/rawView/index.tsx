import { JSONViewer } from '@renderer/primitives/display/jsonViewer';
import { memo, useMemo } from 'react';

export interface RawViewProps {
  data: unknown;
  currentPage?: number;
  pageSize?: number;
}

export const RawView = memo(
  ({ data, currentPage = 1, pageSize = 50 }: RawViewProps): React.JSX.Element => {
    const jsonString = useMemo(() => {
      try {
        let dataToSerialize = data;

        // Paginate if data is an array
        if (Array.isArray(data)) {
          const startIndex = (currentPage - 1) * pageSize;
          dataToSerialize = data.slice(startIndex, startIndex + pageSize);
        }

        // Extended JSON format is already JSON-safe, so we can stringify directly
        return JSON.stringify(dataToSerialize, null, 2);
      } catch {
        return JSON.stringify(data, null, 2);
      }
    }, [data, currentPage, pageSize]);

    return (
      <div className="h-full p-2" data-testid="raw-view-container">
        <JSONViewer value={jsonString} height="100%" />
      </div>
    );
  },
  (prevProps, nextProps) => {
    // Only re-render if data, page, or pageSize actually changed
    return (
      prevProps.data === nextProps.data &&
      prevProps.currentPage === nextProps.currentPage &&
      prevProps.pageSize === nextProps.pageSize
    );
  }
);

RawView.displayName = 'RawView';
