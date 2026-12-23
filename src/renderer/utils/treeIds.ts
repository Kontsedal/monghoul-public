// ID encoding/decoding utilities for tree view. The parts are joined with ASCII Record
// Separator; `@shared/tree/treeIdSeparator` says where that is ambiguous.
import { TREE_ID_SEPARATOR as ID_SEP } from '@shared/tree/treeIdSeparator';

export const encodeTreeId = (type: string, ...parts: string[]): string => {
  return `${type}:${parts.join(ID_SEP)}`;
};

export const decodeTreeId = (id: string, type: string): string[] => {
  const prefix = `${type}:`;
  if (!id.startsWith(prefix)) return [];
  return id.slice(prefix.length).split(ID_SEP);
};
