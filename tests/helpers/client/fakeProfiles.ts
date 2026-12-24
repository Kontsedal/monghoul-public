import type { ConnectionData } from '@shared/types';
import { vi } from 'vitest';
import { profileViewOf } from './profileView';

/**
 * The two safe profile routes a fake sidecar serves for these rows: `providerProfiles.list` (the
 * summaries, in the rows' order) and `providerProfiles.get` (each row's safe view). The
 * renderer's `profilesQuery` reads profiles only through them; the rows can be partial.
 *
 * `rows` is read per call, so a test that swaps its rows sees the swap on the next read. A row is
 * a MongoDB profile unless it names another `providerId`: then its summary and its view carry
 * that engine, and `profilesQuery` leaves it out, as it does in the app.
 */
export function fakeProfileRoutes(rows: () => readonly unknown[]) {
  const all = () =>
    rows().map(
      (row) => ({ uri: 'mongodb://localhost:27017', ...(row as object) }) as ConnectionData
    );
  return {
    /** The rows themselves, for `catalogFromTreeRoute`: no route of the sidecar. */
    rows: () => rows(),
    list: {
      query: vi.fn(async (_input?: unknown, _options?: unknown) =>
        all().map((row, sortOrder) => ({
          id: row.id,
          providerId: providerIdOf(row),
          name: row.name,
          color: row.color ?? null,
          sortOrder,
          configRevision: row.configRevision ?? 1,
          availability: 'available' as const
        }))
      )
    },
    get: {
      query: vi.fn(async (input: { connectionId: string }, _options?: unknown) => {
        const row = all().find((candidate) => candidate.id === input.connectionId);
        if (!row) {
          throw Object.assign(new Error(`Connection ${input.connectionId} not found`), {
            data: { code: 'NOT_FOUND' }
          });
        }
        return { ...profileViewOf(row), providerId: providerIdOf(row) };
      })
    }
  };
}

/** The engine a fake row names, MongoDB when it names none. */
function providerIdOf(row: object): string {
  return (row as { providerId?: string }).providerId ?? 'mongodb';
}
