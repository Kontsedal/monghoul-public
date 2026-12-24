/**
 * Whether this client run measures coverage, as `vitest.config.ts` sets it. v8 coverage counts
 * every statement, so a test that times the code skips under it: its budget holds for the code,
 * not for the code and the counter.
 */
export const COVERAGE_RUN = process.env['MONGHOUL_COVERAGE_RUN'] === '1';
