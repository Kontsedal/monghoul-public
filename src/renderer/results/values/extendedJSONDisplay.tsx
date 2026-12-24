import { extractExtendedJSONValue } from '@renderer/results/values/extendedJSON';
import {
  getExtendedJSONType,
  getRawValue,
  getTypeName,
  isExpandable,
  isExtendedJSONType
} from '@renderer/results/values/extendedJSONValues';
import { getMongoTypeColorCSS } from '@renderer/theme';
import type React from 'react';
import {
  CELL_PREVIEW_BUDGET_CHARS,
  formatInlineJSON,
  regexLiteral,
  resolveDateNode
} from './jsonHighlight';

export {
  CELL_PREVIEW_BUDGET_CHARS,
  formatInlineJSON,
  type InlineRun,
  inlineJSONRuns,
  regexLiteral,
  SyntaxHighlightedJSON
} from './jsonHighlight';
/**
 * The pure half of this file lives in `extendedJSONValues.ts` — a controller may not import a view module,
 * and three of them need those five functions. Re-exported here so every consumer's import
 * path is unchanged.
 */
export { getExtendedJSONType, getRawValue, getTypeName, isExpandable, isExtendedJSONType };

// Format value for display (used in TreeView)
export const formatDisplayValue = (value: unknown): React.ReactNode => {
  if (value === null) {
    return (
      <span
        className="italic"
        style={{ color: 'var(--color-mongo-type-null, var(--color-foreground-tertiary))' }}
      >
        null
      </span>
    );
  }
  if (value === undefined) {
    return (
      <span
        className="italic"
        style={{ color: 'var(--color-mongo-type-undefined, var(--color-foreground-tertiary))' }}
      >
        undefined
      </span>
    );
  }

  // Handle Extended JSON format
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const extJSONType = getExtendedJSONType(value as Record<string, unknown>);
    if (extJSONType) {
      const extValue = value as Record<string, unknown>;
      const key = Object.keys(extValue)[0]!;
      const val = extValue[key];

      switch (key) {
        case '$oid':
          return (
            <span className="font-mono" style={{ color: getMongoTypeColorCSS('objectId') }}>
              "{String(val)}"
            </span>
          );
        case '$date':
          return (
            <span style={{ color: getMongoTypeColorCSS('date') }}>{resolveDateNode(val)}</span>
          );
        case '$numberLong':
        case '$numberDecimal':
        case '$numberInt':
        case '$numberDouble':
          return <span style={{ color: getMongoTypeColorCSS('number') }}>{String(val)}</span>;
        case '$regex': {
          const pattern = typeof val === 'string' ? val : String(val);
          return <span style={{ color: getMongoTypeColorCSS('regexp') }}>/{pattern}/</span>;
        }
        case '$regularExpression':
          return <span style={{ color: getMongoTypeColorCSS('regexp') }}>{regexLiteral(val)}</span>;
        case '$binary':
          return (
            <span className="italic" style={{ color: getMongoTypeColorCSS('binary') }}>
              Binary data
            </span>
          );
        case '$timestamp': {
          const tsVal = val as { t?: number; i?: number };
          return (
            <span style={{ color: getMongoTypeColorCSS('timestamp') }}>
              Timestamp({tsVal.t}, {tsVal.i})
            </span>
          );
        }
        case '$minKey':
          return <span style={{ color: getMongoTypeColorCSS('minKey') }}>MinKey</span>;
        case '$maxKey':
          return <span style={{ color: getMongoTypeColorCSS('maxKey') }}>MaxKey</span>;
        case '$symbol':
          return (
            <span style={{ color: getMongoTypeColorCSS('symbol') }}>Symbol({String(val)})</span>
          );
        case '$code':
          return (
            <span className="italic" style={{ color: getMongoTypeColorCSS('code') }}>
              Code
            </span>
          );
        case '$ref':
          return (
            <span className="italic" style={{ color: getMongoTypeColorCSS('dbRef') }}>
              DBRef
            </span>
          );
        case '$undefined':
          return (
            <span className="italic" style={{ color: getMongoTypeColorCSS('undefined') }}>
              undefined
            </span>
          );
        default:
          return <span style={{ color: 'var(--color-foreground-secondary)' }}>{String(val)}</span>;
      }
    }
  }

  if (Array.isArray(value)) {
    return <span className="text-xs font-mono">{formatInlineJSON(value, 80)}</span>;
  }

  if (typeof value === 'object') {
    return <span className="text-xs font-mono">{formatInlineJSON(value, 80)}</span>;
  }

  if (typeof value === 'string') {
    return <span style={{ color: getMongoTypeColorCSS('string') }}>"{value}"</span>;
  }

  if (typeof value === 'number') {
    return <span style={{ color: getMongoTypeColorCSS('number') }}>{value}</span>;
  }

  if (typeof value === 'boolean') {
    return <span style={{ color: getMongoTypeColorCSS('boolean') }}>{String(value)}</span>;
  }

  return <span>{String(value)}</span>;
};

// Format cell value for display (used in TableView — slightly different formatting)
export const formatCellValue = (value: unknown): React.ReactNode => {
  if (value === null) {
    return (
      <span
        className="italic font-medium"
        style={{ color: 'var(--color-section-resultViewer-jsonNullColor)' }}
      >
        null
      </span>
    );
  }
  if (value === undefined) {
    return (
      <span
        className="italic font-medium"
        style={{ color: 'var(--color-section-resultViewer-jsonNullColor)' }}
      >
        &mdash;
      </span>
    );
  }

  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (isExtendedJSONType(value)) {
      const extValue = value as Record<string, unknown>;
      const key = Object.keys(extValue)[0]!;
      const val = extValue[key];

      switch (key) {
        case '$oid':
          return (
            <span className="font-mono text-xs" style={{ color: getMongoTypeColorCSS('objectId') }}>
              "{String(val)}"
            </span>
          );
        case '$date':
          return (
            <span className="font-mono text-xs" style={{ color: getMongoTypeColorCSS('date') }}>
              {resolveDateNode(val)}
            </span>
          );
        case '$numberLong':
        case '$numberDecimal':
        case '$numberInt':
        case '$numberDouble':
          return (
            <span className="font-medium" style={{ color: getMongoTypeColorCSS('number') }}>
              {String(val)}
            </span>
          );
        case '$regex': {
          const pattern = typeof val === 'string' ? val : String(val);
          return (
            <span className="font-mono text-xs" style={{ color: getMongoTypeColorCSS('regexp') }}>
              /{pattern}/
            </span>
          );
        }
        case '$regularExpression':
          return (
            <span className="font-mono text-xs" style={{ color: getMongoTypeColorCSS('regexp') }}>
              {regexLiteral(val)}
            </span>
          );
        case '$binary':
          return (
            <span
              className="italic font-medium text-xs"
              style={{ color: getMongoTypeColorCSS('binary') }}
            >
              Binary
            </span>
          );
        case '$timestamp':
          return (
            <span
              className="italic font-medium text-xs"
              style={{ color: getMongoTypeColorCSS('timestamp') }}
            >
              Timestamp
            </span>
          );
        case '$minKey':
        case '$maxKey':
          return (
            <span
              className="font-medium text-xs"
              style={{ color: getMongoTypeColorCSS(key === '$minKey' ? 'minKey' : 'maxKey') }}
            >
              {key === '$minKey' ? 'MinKey' : 'MaxKey'}
            </span>
          );
        default:
          return (
            <span style={{ color: 'var(--color-section-resultViewer-jsonStringColor)' }}>
              {String(val)}
            </span>
          );
      }
    }
  }

  if (Array.isArray(value)) {
    return (
      <span className="text-xs font-mono">
        {formatInlineJSON(value, CELL_PREVIEW_BUDGET_CHARS)}
      </span>
    );
  }

  if (typeof value === 'object') {
    return (
      <span className="text-xs font-mono">
        {formatInlineJSON(value, CELL_PREVIEW_BUDGET_CHARS)}
      </span>
    );
  }

  if (typeof value === 'string') {
    return <span style={{ color: getMongoTypeColorCSS('string') }}>"{value}"</span>;
  }

  if (typeof value === 'number') {
    return <span style={{ color: getMongoTypeColorCSS('number') }}>{value}</span>;
  }

  if (typeof value === 'boolean') {
    return (
      <span className="font-medium" style={{ color: getMongoTypeColorCSS('boolean') }}>
        {String(value)}
      </span>
    );
  }

  return <span>{String(value)}</span>;
};

// Type badge component for MongoDB types
export const TypeBadge = ({
  type,
  compact = false,
  colorType
}: {
  type: string;
  compact?: boolean;
  /** The type whose colour the badge takes, when the word is another engine's. */
  colorType?: string;
}): React.JSX.Element => {
  const typeColor = getMongoTypeColorCSS(colorType ?? type);

  return (
    <span
      className={`tree-type-badge ${compact ? 'tree-type-badge--compact' : ''}`}
      style={{ '--badge-color': typeColor } as React.CSSProperties}
    >
      {type}
    </span>
  );
};

const PREVIEW_SKIP_FIELDS = new Set([
  '_id',
  '__v',
  '_v',
  '_version',
  'createdAt',
  'updatedAt',
  'created_at',
  'updated_at',
  'deletedAt',
  'deleted_at',
  'modifiedAt',
  'modified_at',
  'timestamp',
  'lastModified',
  'last_modified',
  'dateCreated',
  'dateUpdated',
  'date_created',
  'date_updated'
]);

export const getDocumentPreview = (document: Record<string, unknown>, maxLength = 100): string => {
  const parts: string[] = [];

  for (const [key, value] of Object.entries(document)) {
    if (PREVIEW_SKIP_FIELDS.has(key)) continue;

    let valueStr: string;

    if (value === null) {
      valueStr = 'null';
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      const objectValue = value as Record<string, unknown>;
      if (isExtendedJSONType(objectValue)) {
        const extJSONType = getExtendedJSONType(objectValue);
        if (extJSONType === 'ObjectId') continue;
        const extValue = extractExtendedJSONValue(objectValue);
        valueStr = typeof extValue === 'string' ? extValue : String(extValue ?? '');
      } else {
        valueStr = '{...}';
      }
    } else if (Array.isArray(value)) {
      valueStr = `[${value.length}]`;
    } else if (typeof value === 'string') {
      valueStr = value;
    } else {
      valueStr = String(value);
    }

    if (valueStr.length > 25) {
      valueStr = `${valueStr.slice(0, 22)}...`;
    }

    parts.push(`${key}: ${valueStr}`);

    const preview = parts.join(' \u00b7 ');
    if (preview.length > maxLength) {
      parts.pop();
      break;
    }
  }

  return parts.join(' \u00b7 ');
};
