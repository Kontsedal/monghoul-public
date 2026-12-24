/** Copies from a SQL result to the clipboard, each with a toast that says what the text lost. */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import type { SqlCell, SqlResult } from '@shared/providers/sql/sqlResult';
import type { ProviderGrid } from '../grid/providerQuery.grid';
import {
  type CopyPart,
  partHasBytes,
  partHasCut,
  partHasNull,
  partJson,
  partTsv
} from './providerResult.copy';
import type { ResultTarget } from './providerResult.target';

export function createResultCopying(
  ctx: Ctx,
  inputs: { result: ReadSignal<SqlResult | null>; grid: ProviderGrid }
) {
  const { grid } = inputs;
  function copy(text: string, cut: boolean, nullAsEmpty = false, bytes = false): void {
    const notes = [
      ...(cut ? ['Some values are cut: the copy holds their start.'] : []),
      // Text cannot tell those bytes from the text \x...; JSON keeps the typed cell.
      ...(bytes
        ? [
            'Some values are bytes that are not UTF-8 text: the copy writes them as \\x and their hex.'
          ]
        : []),
      // TSV has no NULL: the UI says so.
      ...(nullAsEmpty ? ['NULL values are empty fields, as empty text is.'] : [])
    ];
    void ctx.deps.clipboard
      .writeText(text)
      .then(() =>
        ctx.deps.toast.success(
          notes.length > 0 ? `Copied. ${notes.join(' ')}` : 'Copied to clipboard'
        )
      )
      .catch(() => ctx.deps.toast.error('Failed to copy to clipboard'));
  }
  function copyPart(part: CopyPart, format: 'tsv' | 'json'): void {
    const result = inputs.result.peek();
    if (!result) return;
    copy(
      format === 'tsv' ? partTsv(result, part) : partJson(result, part),
      partHasCut(result, part),
      format === 'tsv' && partHasNull(result, part),
      format === 'tsv' && partHasBytes(result, part)
    );
  }
  const cellOf = (target: ResultTarget): SqlCell | undefined => {
    const ordinal = grid.columns.peek().findIndex((column) => column.id === target.columnId);
    return target.rowIndex === undefined || ordinal < 0
      ? undefined
      : grid.rows.peek()[target.rowIndex]?.[ordinal];
  };
  return { copy, copyPart, cellOf };
}

export type ResultCopying = ReturnType<typeof createResultCopying>;
