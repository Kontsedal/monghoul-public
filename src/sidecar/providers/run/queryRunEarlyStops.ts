/**
 * The stops that come before a run registers. A run that marks its tab, or a route that
 * plans its statement before it asks to run (a table dialog's design), is expected: a stop of it
 * in that time cannot reach the operation, so it is kept here, and the run stops when it
 * registers. The route of an expected run ends with `take`, so a later stop finds nothing.
 */
export class EarlyStops {
  private readonly expected = new Set<string>();
  private readonly kept = new Set<string>();

  /** The run is on its way to register: from now a stop of it is kept. */
  expect(operationId: string): void {
    this.expected.add(operationId);
  }

  /** A stop of an expected run: kept, and true. False for any other ID. */
  keep(operationId: string): boolean {
    if (!this.expected.has(operationId)) return false;
    this.kept.add(operationId);
    return true;
  }

  /** Whether a stop of the run is kept. The run stays expected. */
  has(operationId: string): boolean {
    return this.kept.has(operationId);
  }

  /** The run registered, or its route ended: it is no longer expected. True when a stop was kept. */
  take(operationId: string): boolean {
    this.expected.delete(operationId);
    return this.kept.delete(operationId);
  }
}
