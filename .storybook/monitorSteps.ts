import { click, type SceneStep } from './scene';

/**
 * A full minute of monitor history, drawn in the 1m window.
 *
 * The monitor fixtures move each sample 5 seconds on, and Pause then Resume refetches through the
 * app's own control. Twelve pairs plus the first read make 13 samples, one minute, and the 1m
 * window then draws every trend chart from edge to edge. With three or five pairs, the default 5m
 * window would put every line in the last few percent of its chart.
 */
export const FULL_MINUTE: SceneStep[] = [
  ...Array.from({ length: 12 }, () => [
    click('[aria-label="Pause monitoring"]'),
    click('[aria-label="Resume monitoring"]')
  ]).flat(),
  click('input[aria-label="1m"]')
];
