/** What the menus of a SQL result open on, and what they act with. */
import type { ReadSignal } from '@kontsedal/olas-core';
import type { ExportResultDropdownApi } from '@renderer/results/components/exportResultDropdown/exportResultDropdown.controller';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import type { ProviderEdit } from '../edit/providerQuery.edit';
import type { ProviderMutation } from '../edit/providerQuery.mutation';
import type { ProviderReview } from '../edit/providerQuery.review';
import type { ProviderGrid } from '../grid/providerQuery.grid';
import type { ProviderFilter } from './providerQuery.filter';

export type ResultTargetKind = 'cell' | 'header' | 'row' | 'selection' | 'background';

/** What a result menu opened on, captured at the open. */
export interface ResultTarget {
  kind: ResultTargetKind;
  /** The result's operation: a target of another is gone. */
  operationId: string;
  rowIndex?: number;
  columnId?: string;
}

export interface ResultMenusInputs {
  /** The grid edits; absent: the menus have no edit rows. */
  edit?: ProviderEdit;
  mutation?: ProviderMutation;
  review?: ProviderReview;
  /** The result the menus act on: a read, or a RETURNING write, with rows. */
  result: ReadSignal<SqlResult | null>;
  grid: ProviderGrid;
  tabId: string;
  /** The draft's connection, for the Browse draft Open table opens. */
  connectionId: ReadSignal<string | undefined>;
  /** Click-to-filter; absent: no filter or query sort rows. */
  filter?: ProviderFilter;
  /** MongoDB's export menu of the result header; absent: Export Loaded Results is off. */
  exportMenu?: ExportResultDropdownApi;
}
