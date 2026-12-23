/**
 * Unwraps `chartViewController`'s signals into the plain-value `ChartViewController` and pushes the
 * props in. The chart write is the hub's.
 *
 * `ChartViewView` is memoised and gets one controller object, so every value must be in the
 * `useMemo` array; `chartView.bridge.client.test.tsx` pins it. `isEditing` moves alone (Edit and Cancel).
 * `data` and `chartConfig` are layout pushes; `onConfigSave` is passive, and without it a save
 * never reaches the hub.
 */
import { useValue } from '@kontsedal/olas-react';
import type { ChartViewApi } from '@renderer/results/views/chartView/chartView.controller';
import type { ChartViewProps } from '@renderer/results/views/chartView/types';
import { useCallback, useEffect, useLayoutEffect, useMemo } from 'react';
import type { ChartViewController } from './chartView.view.types';

export function useChartViewBridge(api: ChartViewApi, props: ChartViewProps): ChartViewController {
  const { data, chartConfig, onConfigSave, isSmall = false } = props;

  // Input pushes are layout effects: they feed the sync effect and the render-time branch.
  useLayoutEffect(() => {
    api.setData(data);
  }, [api, data]);
  useLayoutEffect(() => {
    api.setChartConfig(chartConfig);
  }, [api, chartConfig]);
  /** The responsive gauge: the editor draws its chart with it. */
  useLayoutEffect(() => {
    api.setIsSmall(isSmall);
  }, [api, isSmall]);
  // Command push — passive (handler-only).
  useEffect(() => {
    api.setOnConfigSave(onConfigSave);
  }, [api, onConfigSave]);

  const onEdit = useCallback(() => api.onEdit(), [api]);

  const isEditing = useValue(api.isEditing);
  const localConfig = useValue(api.localConfig);
  const dataArray = useValue(api.dataArray);
  const profile = useValue(api.profile);
  const fieldKinds = useValue(api.fieldKinds);
  const rounding = useValue(api.rounding);
  /** The editor child — `null` whenever the saved chart is showing. */
  const editorApi = useValue(api.editor.items, { select: (items) => items[0]?.api ?? null });

  // biome-ignore lint/correctness/useExhaustiveDependencies: `api` is this hook's PARAMETER, not an outer-scope value — keeping it in the list is what makes the controller object follow a member swap. Biome's rule cannot see the difference.
  return useMemo<ChartViewController>(
    () => ({
      isEditing,
      localConfig,
      editorApi,
      dataArray,
      profile,
      fieldKinds,
      rounding,
      onEdit
    }),
    [api, isEditing, localConfig, editorApi, dataArray, profile, fieldKinds, rounding, onEdit]
  );
}
