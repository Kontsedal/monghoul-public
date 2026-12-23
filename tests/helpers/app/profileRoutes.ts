import { toMongoProfileInput } from '@shared/providers/mongodb/mongoProfileInput';
import type { ConnectionProfile } from '@sidecar/providers/mongodb/catalog/connectionService';
import type { TestApp } from '../testApp';

/**
 * The providerProfiles routes, called with the payload the connection modal builds. The old
 * `connectionTree` profile routes took that payload; the new ones take the strict input, and
 * `toMongoProfileInput` is the one mapping the modal uses too. So a case written against the old
 * routes keeps its payload, and its meaning, through the new ones.
 */

type Caller = TestApp['caller'];
type Payload = Parameters<typeof toMongoProfileInput>[0];

async function readBack(app: Pick<TestApp, 'profiles'>, id: string): Promise<ConnectionProfile> {
  const profile = (await app.profiles()).find((row) => row.id === id);
  if (!profile) throw new Error(`profile ${id} did not read back`);
  return profile;
}

/** Creates a profile and returns it decoded, secrets included (`TestApp.profiles`). */
export async function addConnection(
  app: Pick<TestApp, 'caller' | 'profiles'>,
  payload: Payload
): Promise<ConnectionProfile> {
  const { id } = await app.caller.providerProfiles.create({
    profile: toMongoProfileInput(payload)
  });
  return readBack(app, id);
}

/** Saves a profile at the revision it has now, as the modal does with the profile it opened. */
export async function editConnection(
  caller: Caller,
  payload: Payload & { id: string; expectedConfigRevision?: number }
): Promise<void> {
  const { id, expectedConfigRevision, ...fields } = payload;
  const current = (await caller.providerProfiles.list()).find((row) => row.id === id);
  await caller.providerProfiles.update({
    connectionId: id,
    expectedConfigRevision: expectedConfigRevision ?? current?.configRevision ?? 1,
    profile: toMongoProfileInput(fields)
  });
}

/** Tests a configuration; `saved` names the profile it edits. */
export async function testConnection(
  caller: Caller,
  payload: Payload & { operationId?: string },
  saved: string | null = null
): Promise<void> {
  const { operationId, ...fields } = payload;
  // A MongoDB test answers nothing.
  await caller.providerProfiles.test({
    operationId: operationId ?? crypto.randomUUID(),
    profile: toMongoProfileInput(fields),
    saved: saved ? { connectionId: saved } : null
  });
}

/** Deletes a profile and keeps its favorites, as the sidebar does until M06. */
export async function deleteConnection(caller: Caller, input: { id: string }): Promise<void> {
  await caller.providerProfiles.delete({ connectionId: input.id, favorites: 'keep' });
}
