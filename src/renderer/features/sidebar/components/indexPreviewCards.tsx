import { formatBytes, formatCount, formatRelativeTime } from '@renderer/utils/formatters';
import { MdKey, MdShield, MdSpeed, MdStorage } from 'react-icons/md';
import type { IndexesPreviewData, IndexPreviewData } from '../preview/sidebar.previewTypes';
import { CardShell, getCardPosition, type PreviewCardProps } from './previewCardShell';

/**
 * The two index hover cards: one index in detail, and the folder's summary of all of them.
 *
 * Split from the other preview cards because they are the only two that read index shapes — keys,
 * uniqueness, usage counts — which nothing else in the sidebar does.
 */

interface IndexPreviewCardProps extends PreviewCardProps {
  data: IndexPreviewData;
}

function formatTTL(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)}h`;
  return `${Math.round(seconds / 86400)}d`;
}

export const IndexPreviewCard = ({ data, anchorRect, sidebarRight }: IndexPreviewCardProps) => {
  const { left, top, cardWidth } = getCardPosition(anchorRect, sidebarRight);

  const flags: string[] = [];
  if (data.unique) flags.push('Unique');
  if (data.sparse) flags.push('Sparse');
  if (data.partialFilterExpression) flags.push('Partial');
  if (data.expireAfterSeconds != null) flags.push(`TTL (${formatTTL(data.expireAfterSeconds)})`);

  const keyFields = Object.entries(data.key).map(
    ([field, dir]) => `${field}: ${dir === 1 ? 'asc' : 'desc'}`
  );

  return (
    <CardShell left={left} top={top} width={cardWidth}>
      <div className="flex items-center gap-1.5">
        <span className="text-xs font-medium truncate" style={{ color: 'var(--color-foreground)' }}>
          {data.indexName}
        </span>
      </div>
      <div className="text-10 truncate" style={{ color: 'var(--color-foreground-tertiary)' }}>
        {data.connectionName} &rsaquo; {data.dbName} &rsaquo; {data.collectionName}
      </div>

      <div className="pt-1.5 border-t space-y-0.5" style={{ borderColor: 'var(--color-border)' }}>
        <div className="flex items-center gap-1.5">
          <MdKey size={11} style={{ color: 'var(--color-foreground-tertiary)' }} />
          <span
            className="text-10 font-medium"
            style={{ color: 'var(--color-foreground-secondary)' }}
          >
            Fields
          </span>
        </div>
        {keyFields.map((field) => (
          <div key={field} className="pl-4">
            <span
              className="text-10 font-mono"
              style={{ color: 'var(--color-foreground-secondary)' }}
            >
              {field}
            </span>
          </div>
        ))}
      </div>

      {flags.length > 0 && (
        <div className="pt-1.5 border-t space-y-1" style={{ borderColor: 'var(--color-border)' }}>
          {flags.map((flag) => (
            <div key={flag} className="flex items-center gap-1.5">
              <MdShield size={11} style={{ color: 'var(--color-warning)' }} />
              <span className="text-11" style={{ color: 'var(--color-foreground-secondary)' }}>
                {flag}
              </span>
            </div>
          ))}
        </div>
      )}

      {(data.size != null || data.accessOps != null) && (
        <div className="pt-1.5 border-t space-y-1" style={{ borderColor: 'var(--color-border)' }}>
          {data.size != null && (
            <div className="flex items-center gap-1.5">
              <MdStorage size={11} style={{ color: 'var(--color-info)' }} />
              <span className="text-11" style={{ color: 'var(--color-foreground-secondary)' }}>
                {formatBytes(data.size)}
              </span>
            </div>
          )}
          {data.accessOps != null && (
            <div className="flex items-center gap-1.5">
              <MdSpeed
                size={11}
                style={{
                  color:
                    data.accessOps > 0 ? 'var(--color-success)' : 'var(--color-foreground-tertiary)'
                }}
              />
              <span className="text-11" style={{ color: 'var(--color-foreground-secondary)' }}>
                {formatCount(data.accessOps)} ops
                {data.accessSince ? ` since ${formatRelativeTime(data.accessSince)}` : ''}
              </span>
            </div>
          )}
        </div>
      )}
    </CardShell>
  );
};

interface IndexesPreviewCardProps extends PreviewCardProps {
  data: IndexesPreviewData;
}

export const IndexesPreviewCard = ({ data, anchorRect, sidebarRight }: IndexesPreviewCardProps) => {
  const { left, top, cardWidth } = getCardPosition(anchorRect, sidebarRight);

  const uniqueCount = data.indexes.filter((i) => i.unique).length;
  const sparseCount = data.indexes.filter((i) => i.sparse).length;
  const totalOps = data.indexes.reduce((sum, i) => sum + (i.accessOps ?? 0), 0);

  return (
    <CardShell left={left} top={top} width={cardWidth}>
      <div className="flex items-center gap-1.5">
        <span className="text-xs font-medium truncate" style={{ color: 'var(--color-foreground)' }}>
          Indexes
        </span>
        <span className="text-10" style={{ color: 'var(--color-foreground-tertiary)' }}>
          ({data.indexes.length})
        </span>
      </div>
      <div className="text-10 truncate" style={{ color: 'var(--color-foreground-tertiary)' }}>
        {data.connectionName} &rsaquo; {data.dbName} &rsaquo; {data.collectionName}
      </div>

      <div className="pt-1.5 border-t space-y-1" style={{ borderColor: 'var(--color-border)' }}>
        {data.totalIndexSize != null && data.totalIndexSize > 0 && (
          <div className="flex items-center gap-1.5">
            <MdStorage size={11} style={{ color: 'var(--color-info)' }} />
            <span className="text-11" style={{ color: 'var(--color-foreground-secondary)' }}>
              {formatBytes(data.totalIndexSize)} total
            </span>
          </div>
        )}
        {totalOps > 0 && (
          <div className="flex items-center gap-1.5">
            <MdSpeed size={11} style={{ color: 'var(--color-success)' }} />
            <span className="text-11" style={{ color: 'var(--color-foreground-secondary)' }}>
              {formatCount(totalOps)} total ops
            </span>
          </div>
        )}
        {(uniqueCount > 0 || sparseCount > 0) && (
          <div className="flex items-center gap-1.5">
            <MdShield size={11} style={{ color: 'var(--color-warning)' }} />
            <span className="text-11" style={{ color: 'var(--color-foreground-secondary)' }}>
              {[
                uniqueCount > 0 ? `${uniqueCount} unique` : '',
                sparseCount > 0 ? `${sparseCount} sparse` : ''
              ]
                .filter(Boolean)
                .join(', ')}
            </span>
          </div>
        )}
      </div>

      {data.indexes.length > 0 && (
        <div className="pt-1.5 border-t space-y-0.5" style={{ borderColor: 'var(--color-border)' }}>
          {data.indexes.slice(0, 6).map((index) => (
            <div key={index.name} className="flex items-center gap-1.5">
              <MdKey size={10} style={{ color: 'var(--color-foreground-tertiary)' }} />
              <span
                className="text-10 truncate flex-1"
                style={{ color: 'var(--color-foreground-secondary)' }}
              >
                {index.name}
              </span>
              {index.size != null && (
                <span className="text-10 shrink-0" style={{ color: 'var(--color-info)' }}>
                  {formatBytes(index.size)}
                </span>
              )}
            </div>
          ))}
          {data.indexes.length > 6 && (
            <div className="text-10 pl-4" style={{ color: 'var(--color-foreground-tertiary)' }}>
              +{data.indexes.length - 6} more
            </div>
          )}
        </div>
      )}
    </CardShell>
  );
};
