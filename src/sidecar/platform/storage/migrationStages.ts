/**
 * The migration stages in apply order. Append-only: a landed stage never moves, is never removed
 * and keeps its body; a fix is a new stage, and an id is never reused. Each changes the head schema
 * (`schemaSql.ts`) the same way (`freshSchema.unit.test.ts`).
 */

import { autoSavedSplitsStage } from './stages/autoSavedSplits';
import { catalogPageOrderStage } from './stages/catalogPageOrder';
import { connectionsIdentityStage } from './stages/connectionsIdentity';
import { connectionsProviderConfigStage } from './stages/connectionsProviderConfig';
import { favoriteSavedByStage } from './stages/favoriteSavedBy';
import { favoritesFormerNameStage } from './stages/favoritesFormerName';
import { favoritesSetNullStage } from './stages/favoritesSetNull';
import { favoriteViewColumnsStage } from './stages/favoriteViewColumns';
import { legacyLogRedactionStage } from './stages/legacyLogRedaction';
import { mcpActivityIdentityStage } from './stages/mcpActivityIdentity';
import { mcpToolsToReviewStage } from './stages/mcpToolsToReview';
import { mongodbCatalogListingsStage } from './stages/mongodbCatalogListings';
import { mongodbStageEditsStage } from './stages/mongodbStageEdits';
import { operationLogsActivityStage } from './stages/operationLogsActivity';
import { providerCatalogStage } from './stages/providerCatalog';
import { providerDescriptionsStage } from './stages/providerDescriptions';
import { redisTabTypeStage } from './stages/redisTabType';
import { savedWorkVariantsStage } from './stages/savedWorkVariants';
import { sidebarNodesStage } from './stages/sidebarNodes';
import type { MigrationStage } from './stages/stage';
import { tabsDropPageSizeStage } from './stages/tabsDropPageSize';
import { transactionReceiptsStage } from './stages/transactionReceipts';
import { treeChildIdsStage } from './stages/treeChildIds';
import { v1BaselineStage } from './stages/v1Baseline';
import { writeReceiptIndexesStage } from './stages/writeReceiptIndexes';

export const STAGES: readonly MigrationStage[] = [
  v1BaselineStage,
  connectionsIdentityStage,
  favoritesSetNullStage,
  favoritesFormerNameStage,
  mongodbCatalogListingsStage,
  sidebarNodesStage,
  treeChildIdsStage,
  mcpActivityIdentityStage,
  mcpToolsToReviewStage,
  tabsDropPageSizeStage,
  connectionsProviderConfigStage,
  providerCatalogStage,
  savedWorkVariantsStage,
  operationLogsActivityStage,
  legacyLogRedactionStage,
  writeReceiptIndexesStage,
  providerDescriptionsStage,
  autoSavedSplitsStage,
  transactionReceiptsStage,
  catalogPageOrderStage,
  redisTabTypeStage,
  favoriteViewColumnsStage,
  mongodbStageEditsStage,
  favoriteSavedByStage
];
