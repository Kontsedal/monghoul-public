import { profileRecordOf } from '@renderer/data/queries/connections/profileRecords';
import type { ProfileRecord } from '@renderer/data/queries/connections/providerProfiles';
import {
  type MongoProfileView,
  toMongoProfileInput
} from '@shared/providers/mongodb/mongoProfileInput';
import type { createTestTrpcClient } from './testTrpcClient';

/**
 * The providerProfiles routes over the wire, called with the payload the connection modal builds.
 * `toMongoProfileInput` is the mapping the modal uses, so an arrangement keeps its payload through
 * the new routes.
 */

type Client = ReturnType<typeof createTestTrpcClient>;
type Payload = Parameters<typeof toMongoProfileInput>[0];

/** A profile's safe view over the wire; a profile of another provider throws. */
export async function profileView(trpc: Client, connectionId: string): Promise<MongoProfileView> {
  const view = await trpc.providerProfiles.get.query({ connectionId });
  if (view.availability !== 'available' || view.providerId !== 'mongodb')
    throw new Error(`profile ${connectionId} is not MongoDB`);
  return view;
}

/**
 * Every available profile as the renderer reads it (`profilesQuery`): the safe view of each, as a
 * record with no secret field.
 */
export async function profileRecords(trpc: Client): Promise<ProfileRecord[]> {
  const rows = await trpc.providerProfiles.list.query();
  const available = rows.filter((row) => row.availability === 'available');
  return Promise.all(
    available.map(async (row) => profileRecordOf(await profileView(trpc, row.id)))
  );
}

/** Creates a profile and returns its record, as the renderer reads it. */
export async function addConnection(trpc: Client, payload: Payload): Promise<ProfileRecord> {
  const { id } = await trpc.providerProfiles.create.mutate({
    profile: toMongoProfileInput(payload)
  });
  return profileRecordOf(await profileView(trpc, id));
}

/** Saves a profile at the revision it has now, as the modal does with the profile it opened. */
export async function editConnection(
  trpc: Client,
  payload: Payload & { id: string }
): Promise<void> {
  const { id, ...fields } = payload;
  const current = (await trpc.providerProfiles.list.query()).find((row) => row.id === id);
  await trpc.providerProfiles.update.mutate({
    connectionId: id,
    expectedConfigRevision: current?.configRevision ?? 1,
    profile: toMongoProfileInput(fields)
  });
}
