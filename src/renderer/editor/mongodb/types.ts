import type { CollectionSchema } from '@shared/types';

type IndexInfo = {
  name: string;
  keys: Record<string, number>;
};

export type DbSchema = {
  collectionName: string;
  schema: CollectionSchema;
  indexes?: IndexInfo[];
};
