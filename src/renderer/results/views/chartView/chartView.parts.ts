/**
 * The chart's logic as one chunk: the Chart view's controller with its profile, suggestions, kinds
 * and options, and the two helpers a SQL or Redis result's documents need before the chart reads
 * them. `chartView.load.ts` loads it with the first Chart view shown, not at boot
 * (`boot-critical-path.md`, "The plan and the chart load on first use").
 */
export { declareChartColumnTypes } from './chartFields';
export { markSqlChartDocuments } from './chartRoundingNote';
export { chartViewController } from './chartView.controller';
