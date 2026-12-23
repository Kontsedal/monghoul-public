import { memo } from 'react';
import { MdBarChart } from 'react-icons/md';
import type { ChartViewController } from './chartView.view.types';
import { ChartDisplay } from './components/chartDisplay';
import { ChartEditor } from './components/chartEditor';

export const ChartViewView = memo(function ChartViewView({
  controller,
  isSmall = false
}: {
  controller: ChartViewController;
  isSmall?: boolean;
}) {
  const { isEditing, localConfig, editorApi, dataArray, profile, fieldKinds, rounding, onEdit } =
    controller;

  if (dataArray.length === 0) {
    return (
      <div className="h-full flex items-center justify-center">
        <div className="text-center max-w-xs">
          <MdBarChart className="mx-auto mb-2 text-foreground-tertiary" size={36} aria-hidden />
          <h3 className="text-12 font-medium mb-1 text-foreground-tertiary">No data to chart</h3>
          {/* `text-12`, the BODY role in the type scale in `resultHeader.tsx`. `text-10` is the
              row for dense metadata and counts, and an empty state's sentence is read rather
              than scanned: the line `.wiki/guides/ui-guide.md` draws under "Density against
              comfort". */}
          <p className="text-12 text-foreground-tertiary">
            Run a query that returns rows to create a chart.
          </p>
        </div>
      </div>
    );
  }

  // The editor: a fresh result, or Edit over a saved chart.
  if (isEditing || !localConfig) return <ChartEditor api={editorApi} />;

  return (
    <ChartDisplay
      data={dataArray}
      config={localConfig}
      fieldKinds={fieldKinds}
      profile={profile}
      rounding={rounding}
      onEdit={onEdit}
      isSmall={isSmall}
    />
  );
});
