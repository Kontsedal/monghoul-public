import type { ChartRounding } from '@renderer/results/views/chartView/chartRoundingNote';
import type { ChartEditorApi } from '@renderer/results/views/chartView/components/chartEditor.controller';
import type { ChartFieldKinds, ResultProfile } from '@renderer/results/views/chartView/types';
import type { ChartConfig } from '@shared/types';

export type ChartViewController = {
  isEditing: boolean;
  localConfig: ChartConfig | undefined;
  /** The editor, owned by `chartViewController`'s 0-or-1 collection; `null` while the chart shows. */
  editorApi: ChartEditorApi | null;
  dataArray: Record<string, unknown>[];
  profile: ResultProfile;
  /** The fields the chart reads as epoch dates or as numbers from text. */
  fieldKinds: ChartFieldKinds;
  /** What the saved chart rounds, or `null`. */
  rounding: ChartRounding | null;
  onEdit: () => void;
};
