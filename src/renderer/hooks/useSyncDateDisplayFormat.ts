import { useQuery } from '@kontsedal/olas-react';
import { useUiReads } from '@renderer/hooks/useUiReads';
import {
  isDateDisplayFormat,
  setCurrentDateDisplayFormat
} from '@renderer/utils/dateDisplayFormat';
import { useEffect } from 'react';

/**
 * Mirrors the persisted date display format setting into the renderer-side store so date formatters
 * in result viewers re-render when the user changes it. The read is olas-owned, off the root's `ui`
 * subscriptions (`data/uiReads.ts`).
 */
export function useSyncDateDisplayFormat(): void {
  const { data } = useQuery(useUiReads().dateDisplayFormat);

  useEffect(() => {
    if (isDateDisplayFormat(data)) {
      setCurrentDateDisplayFormat(data);
    }
  }, [data]);
}
