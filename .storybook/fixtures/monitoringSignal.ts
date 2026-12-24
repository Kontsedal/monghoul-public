/**
 * The shape the monitor fixtures give their samples: uneven, and the same on every run. One clean
 * sine per metric made every chart the same smooth wave; two sines of unrelated periods plus a
 * hashed jitter look like real load. Deterministic for a given `n` and `phase`, within [-1, 1].
 */
export function uneven(n: number, phase: number): number {
  const slow = 0.5 * Math.sin(n * 0.71 + phase);
  const fast = 0.3 * Math.sin(n * 1.93 + phase * 2.3);
  const hash = Math.sin((n + 1) * 12.9898 + phase * 78.233) * 43_758.5453;
  const jitter = 0.2 * ((hash - Math.floor(hash)) * 2 - 1);
  return slow + fast + jitter;
}
