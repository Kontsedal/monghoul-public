/**
 * A key of a type the inspector has no view for:
 * a vector set, a Bloom filter, a time series. A sentence says so, and for a known module type the
 * info command with the key quoted as redis-cli reads it, with Copy Command and Open in Console.
 * Open in Console puts the command in a new console tab as a draft that runs nothing.
 */

import { Button } from '@renderer/primitives/form/button';
import { redisCliQuote } from '@shared/providers/redis/redisBytesText';
import { bytesOfBase64 } from '@shared/providers/redis/redisChangePlans';

export function RedisOtherValue({
  base64,
  infoCommand,
  onCopy,
  onOpenInConsole
}: {
  base64: string;
  infoCommand: string | null;
  onCopy(text: string): void;
  onOpenInConsole(text: string): void;
}) {
  const command = infoCommand ? `${infoCommand} ${redisCliQuote(bytesOfBase64(base64))}` : null;
  return (
    <div className="flex flex-col gap-2 text-xs" data-testid="redis-other-value">
      <div className="text-foreground-secondary">
        Monghoul has no view for this type. Read it in the console or with redis-cli.
      </div>
      {command ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <code
            className="font-mono rounded border px-2 py-1 break-all"
            style={{ borderColor: 'var(--color-border)' }}
            data-testid="redis-info-command"
          >
            {command}
          </code>
          <Button variant="secondary" size="xs" onClick={() => onCopy(command)}>
            Copy Command
          </Button>
          <Button
            variant="secondary"
            size="xs"
            onClick={() => onOpenInConsole(command)}
            title="Open the command in a new console tab. It runs nothing."
          >
            Open in Console
          </Button>
        </div>
      ) : null}
    </div>
  );
}
