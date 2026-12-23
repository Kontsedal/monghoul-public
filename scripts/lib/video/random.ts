/**
 * The one source of randomness in a recording, and the reason it is seeded.
 *
 * Every "looks like a person" decision below draws a number: how far a pointer bows off the
 * straight line, how long a keystroke takes, whether a pause is 40 ms or 400. Left to
 * `Math.random`, a take that read beautifully cannot be re-recorded — a re-run after an unrelated
 * UI change gives different motion, and there is no way to tell a regression from a dice roll.
 *
 * So one `mulberry32` is threaded through the whole harness, its seed is printed at the start of
 * every run, and `--seed N` reproduces a take exactly.
 */

export class Rng {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  /** Uniform in [0, 1). mulberry32 — 32 bits of state, good enough for motion, tiny. */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Uniform in [min, max). */
  between(min: number, max: number): number {
    return min + this.next() * (max - min);
  }

  /** Uniform integer in [min, max]. */
  int(min: number, max: number): number {
    return Math.floor(this.between(min, max + 1));
  }

  /** True with probability `p`. */
  chance(p: number): boolean {
    return this.next() < p;
  }

  /** One of `items`. Throws on an empty list rather than returning undefined. */
  pick<T>(items: readonly T[]): T {
    const item = items[Math.floor(this.next() * items.length)];
    if (item === undefined) throw new Error('pick() from an empty list');
    return item;
  }

  /**
   * Normal, by Box–Muller, clamped to ±3σ.
   *
   * The clamp is what makes this usable for timing: an unclamped tail produces the occasional
   * 2-second keystroke, which does not read as a person typing, it reads as a stall.
   */
  normal(mean: number, sd: number): number {
    const u = Math.max(this.next(), Number.EPSILON);
    const v = this.next();
    const z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    return mean + sd * Math.max(-3, Math.min(3, z));
  }

  /**
   * Log-normal, which is the shape a keystroke interval actually has: a floor no one types under,
   * a dense hump, and a long right tail for the pauses. A normal distribution over the same mean
   * gives symmetric noise, and symmetric noise around 95 ms reads as a metronome with a wobble.
   */
  logNormal(median: number, sigma: number): number {
    return median * Math.exp(this.normal(0, sigma));
  }
}
