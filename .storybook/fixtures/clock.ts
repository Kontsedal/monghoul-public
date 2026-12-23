/**
 * The day the fixtures live on. `.storybook/clock.ts` runs every story on it.
 *
 * A record fixture (an activity row, a schema's analysis, a favorite's last use) is written as a
 * time shortly before this one. Data fixtures (the orders' own dates, a chart's August series) keep
 * their dates: they are the content, not the record of a recent event.
 *
 * This module has no side effects, so the client tests can import the fixtures without a moved
 * clock.
 */
export const FIXTURE_NOW = Date.parse('2026-10-31T10:00:00.000Z');
