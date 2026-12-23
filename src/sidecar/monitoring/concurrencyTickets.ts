/** One side of the WiredTiger concurrency gate, as the tab reads it. */
export interface TicketPair {
  readAvailable: number;
  readTotal: number;
  writeAvailable: number;
  writeTotal: number;
}

/** The shape both places share: `available` and `totalTickets` per direction. */
interface RawTickets {
  read?: { available?: number; totalTickets?: number };
  write?: { available?: number; totalTickets?: number };
}

/** The two places of a `serverStatus` answer that hold the tickets. */
interface TicketStatus {
  [field: string]: unknown;
  queues?: { [field: string]: unknown; execution?: RawTickets };
  wiredTiger?: { [field: string]: unknown; concurrentTransactions?: RawTickets };
}

/**
 * Where this server keeps its concurrency tickets, which depends on its version: MongoDB 7.0 moved
 * them from `serverStatus().wiredTiger.concurrentTransactions` to
 * `serverStatus().queues.execution`, same field names. The new path is tried first. A missing total
 * falls back to 0, which the card reads as "not reported" and omits; `available ?? 0` with
 * `totalTickets ?? 128` would draw two full red bars on an idle cluster.
 */
export function readConcurrencyTickets(serverStatus: TicketStatus): TicketPair {
  const raw: RawTickets | undefined =
    serverStatus['queues']?.execution ?? serverStatus['wiredTiger']?.concurrentTransactions;

  return {
    readAvailable: raw?.read?.available ?? 0,
    readTotal: raw?.read?.totalTickets ?? 0,
    writeAvailable: raw?.write?.available ?? 0,
    writeTotal: raw?.write?.totalTickets ?? 0
  };
}
