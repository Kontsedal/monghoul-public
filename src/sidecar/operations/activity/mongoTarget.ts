/**
 * The activity target of MongoDB work: the saved profile by ID,
 * revision and name, and the database and collection when the work names them. No URI, no
 * credential and no local path.
 */
import type { SafeActivityTarget } from '@shared/activity';
import type { ActivityBegin } from '../operationLogsService';

export interface MongoTargetProfile {
  id: string;
  name: string;
  configRevision?: number;
}

export function mongoTarget(
  profile: MongoTargetProfile,
  database?: string,
  collection?: string
): SafeActivityTarget {
  return {
    kind: 'saved',
    version: 1,
    profileId: profile.id,
    ...(profile.configRevision === undefined ? {} : { configRevision: profile.configRevision }),
    label: profile.name,
    native: {
      providerId: 'mongodb',
      ...(database ? { database } : {}),
      ...(collection ? { collection } : {})
    }
  };
}

/** The identity of MongoDB work, and the database and collection it names. */
export interface MongoActivityIdentity
  extends Pick<ActivityBegin, 'category' | 'action' | 'origin' | 'source'> {
  parentOperationId?: string | null;
  database?: string;
  collection?: string;
  /** An administration write's description. */
  command?: string;
}

/** The begin fields of MongoDB work's log row: the identity, the profile link and the target. */
export function mongoActivity(
  profile: MongoTargetProfile,
  identity: MongoActivityIdentity
): Omit<ActivityBegin, 'operationId' | 'state'> {
  const { database, collection, command, ...rest } = identity;
  return {
    providerId: 'mongodb',
    ...rest,
    connectionId: profile.id,
    target: mongoTarget(profile, database, collection),
    ...(command === undefined ? {} : { command })
  };
}
