import type { ReadSignal } from '@kontsedal/olas-core';
import type { ElementRefCallback } from '@renderer/platform/viewTypes';
import type { ChartEditorApi } from './chartEditor.controller';

/** The editor's api with each signal read to its value. */
type Values<T> = { [K in keyof T]: T[K] extends ReadSignal<infer V> ? V : T[K] };

/** The contract between the chart editor's bridge and its view. */
export type ChartEditorController = Values<ChartEditorApi> & {
  /** The chart lags a change while it builds; the view dims it meanwhile. */
  isComputing: boolean;
  /** The editor is under 720px wide: the suggestions become a row of chips. */
  narrow: boolean;
  /** The width the editor measures is its root's. */
  containerRef: ElementRefCallback<HTMLDivElement>;
};
