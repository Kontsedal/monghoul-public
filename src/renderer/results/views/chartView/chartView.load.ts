/**
 * The chart's chunk (`chartView.parts.ts`), loaded with the first Chart view shown: MongoDB's result
 * viewer and a SQL or Redis result's chart build their chart member when it is there. The Chart
 * view's own chunk imports the same code, and it shows its empty fallback while either loads
 * (`boot-critical-path.md`, "The plan and the chart load on first use").
 */
import { lazyModule } from '@renderer/platform/lazyModule';

export const chartViewParts = lazyModule(() => import('./chartView.parts'));
