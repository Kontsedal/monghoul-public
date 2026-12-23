/**
 * New Key's form, which takes the inspector's pane: the type, the key, the first part of that type,
 * an optional TTL, Create and Cancel. The
 * key is typed as Go to key reads it (`\xNN`, `\\`). A name that exists keeps the band with its
 * words, and a new key opens in the inspector, where the edit bar adds more parts.
 *
 * A refusal shows under the field it is about, and that field takes the focus: the name's under
 * Key, a JSON, score, entry ID or size refusal under its own field, and a TTL's under TTL. The
 * route's other words show at the band's end. Escape closes the band from any
 * field, the two selects too.
 */
import { useValue } from '@kontsedal/olas-react';
import { base64OfText } from '@renderer/features/redis/inspector/redisInspector.editRules';
import {
  KEY_TAKEN_TEXT,
  type RedisTtlUnit,
  ttlSecondsOf
} from '@renderer/features/redis/keyActions/redisBrowser.keyWrites';
import { base64Of } from '@renderer/features/redis/values/redisValue.bytes';
import { Button } from '@renderer/primitives/form/button';
import { Input } from '@renderer/primitives/form/input';
import { Select } from '@renderer/primitives/form/select';
import { Textarea } from '@renderer/primitives/form/textarea';
import { redisTextBytes } from '@shared/providers/redis/redisBytesText';
import { ENTRY_ID_TEXT, SCORE_TEXT } from '@shared/providers/redis/redisChangePlans';
import {
  EMPTY_NAME_TEXT,
  NEW_JSON_TEXT,
  NEW_KEY_TYPE_WORD,
  NEW_VALUE_BYTES,
  NEW_VALUE_TEXT,
  type RedisNewKey,
  redisPlanRefusal,
  redisPlanText,
  TTL_TEXT
} from '@shared/providers/redis/redisKeyPlans';
import { useEffect, useRef, useState } from 'react';
import type { RedisBrowserBridge } from '../browser/redisBrowser.bridge';
import { copyKeyName, pasteKeyName } from './redisKeyPaste';
import { RedisTtlField, RedisTtlPresets } from './redisTtlField';

type Kind = RedisNewKey['kind'];
type Field = 'value' | 'field' | 'member' | 'score' | 'id';

const KINDS: { value: Kind; label: string }[] = [
  { value: 'string', label: 'String' },
  { value: 'hash', label: 'Hash' },
  { value: 'list', label: 'List' },
  { value: 'set', label: 'Set' },
  { value: 'zset', label: 'Sorted set' },
  { value: 'stream', label: 'Stream' },
  { value: 'json', label: 'JSON' }
];

/** The fields of each type's first part, with their labels and first text. */
const FIELDS: Readonly<
  Record<Kind, { name: Field; label: string; initial: string; multiline?: boolean }[]>
> = {
  string: [{ name: 'value', label: 'Value', initial: '', multiline: true }],
  json: [{ name: 'value', label: 'JSON', initial: '{}', multiline: true }],
  list: [{ name: 'value', label: 'Item', initial: '' }],
  set: [{ name: 'member', label: 'Member', initial: '' }],
  hash: [
    { name: 'field', label: 'Field', initial: '' },
    { name: 'value', label: 'Value', initial: '' }
  ],
  zset: [
    { name: 'member', label: 'Member', initial: '' },
    { name: 'score', label: 'Score', initial: '0' }
  ],
  stream: [
    { name: 'id', label: 'Entry ID', initial: '*' },
    { name: 'field', label: 'Field', initial: '' },
    { name: 'value', label: 'Value', initial: '' }
  ]
};

const firstValues = (kind: Kind) =>
  Object.fromEntries(FIELDS[kind].map((one) => [one.name, one.initial])) as Partial<
    Record<Field, string>
  >;

/** The first part of a kind from the form's texts. */
function contentOf(kind: Kind, values: Partial<Record<Field, string>>): RedisNewKey {
  const b = (name: Field) => base64OfText(values[name] ?? '');
  switch (kind) {
    case 'string':
    case 'json':
    case 'list':
      return { kind, value: b('value') };
    case 'set':
      return { kind, member: b('member') };
    case 'hash':
      return { kind, field: b('field'), value: b('value') };
    case 'zset':
      return { kind, member: b('member'), score: values.score ?? '' };
    case 'stream':
      return { kind, id: values.id ?? '*', field: b('field'), value: b('value') };
  }
}

/** A refusal and the field it is about; `form` is the band's end. */
type FormError = { at: 'key' | 'ttl' | Field | 'form'; text: string };

/** The field of a refusal's words, for the kind's fields and their texts. */
function errorAt(
  text: string,
  kind: Kind,
  values: Partial<Record<Field, string>>
): FormError['at'] {
  if (text === KEY_TAKEN_TEXT || text === EMPTY_NAME_TEXT) return 'key';
  if (text === TTL_TEXT) return 'ttl';
  if (text === NEW_JSON_TEXT) return 'value';
  if (text === SCORE_TEXT) return 'score';
  if (text === ENTRY_ID_TEXT) return 'id';
  if (text === NEW_VALUE_TEXT) {
    const big = FIELDS[kind].find(
      (one) => new TextEncoder().encode(values[one.name] ?? '').length >= NEW_VALUE_BYTES
    );
    if (big) return big.name;
  }
  return 'form';
}

export function RedisNewKeyForm({
  c,
  onClose: closeBand
}: {
  c: RedisBrowserBridge;
  onClose(): void;
}) {
  const busy = useValue(c.keyWrites.busy);
  const [kind, setKind] = useState<Kind>('string');
  const [keyText, setKeyText] = useState('');
  const [values, setValues] = useState(firstValues('string'));
  const [amount, setAmount] = useState('');
  const [unit, setUnit] = useState<RedisTtlUnit>('seconds');
  const [error, setErrorAt] = useState<FormError | null>(null);
  const form = useRef<HTMLFormElement>(null);
  /**
   * Closes the band, and New Key takes the focus back so it does not drop to the page, as Rename
   * and Set TTL give it back.
   */
  const onClose = () => {
    form.current
      ?.closest('[data-testid="redis-key-browser"]')
      ?.querySelector<HTMLElement>('[data-testid="redis-new-key-button"]')
      ?.focus();
    closeBand();
  };
  /** Sets a refusal under its field, or clears it. */
  const setError = (text: string | null, at?: FormError['at']) =>
    setErrorAt(text === null ? null : { at: at ?? errorAt(text, kind, values), text });
  const errorOf = (at: FormError['at']) => (error?.at === at ? error.text : undefined);
  // The field of a refusal takes the focus, so its words are read with it.
  useEffect(() => {
    if (error && error.at !== 'form') {
      form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
    }
  }, [error]);
  const onEscape = (event: { key: string }) => {
    if (event.key === 'Escape') onClose();
  };
  const create = async () => {
    const bytes = redisTextBytes(keyText);
    if ('error' in bytes) {
      setError(bytes.error, 'key');
      return;
    }
    const seconds = amount.trim() === '' ? undefined : ttlSecondsOf(amount, unit);
    if (seconds === null) {
      setError(TTL_TEXT);
      return;
    }
    const key = base64Of(bytes);
    const content = contentOf(kind, values);
    // The plan's own rules first, so a bad JSON or score never reaches the route.
    const refusal = redisPlanRefusal({
      key,
      expect: NEW_KEY_TYPE_WORD[kind],
      type: 'create',
      content,
      ...(seconds === undefined ? {} : { seconds })
    });
    if (refusal) {
      setError(refusal);
      return;
    }
    const words = await c.keyWrites.create(key, content, seconds);
    if (words === null) onClose();
    else setError(words === '' ? null : words);
  };

  // The commands as they are now, for the form's own review. A name or a TTL that is not ready
  // shows none: Create says what is wrong.
  const preview = (() => {
    const bytes = redisTextBytes(keyText);
    if ('error' in bytes || bytes.length === 0) return null;
    const seconds = amount.trim() === '' ? undefined : ttlSecondsOf(amount, unit);
    if (seconds === null) return null;
    return redisPlanText({
      key: base64Of(bytes),
      expect: NEW_KEY_TYPE_WORD[kind],
      type: 'create',
      content: contentOf(kind, values),
      ...(seconds === undefined ? {} : { seconds })
    });
  })();

  return (
    <form
      ref={form}
      className="flex flex-col h-full min-h-0 min-w-0"
      aria-label="New key"
      data-testid="redis-new-key"
      onSubmit={(event) => {
        event.preventDefault();
        void create();
      }}
    >
      <div className="flex flex-col gap-3 flex-1 min-h-0 overflow-auto p-3">
        <div className="flex flex-col gap-0.5">
          <h2 className="text-sm font-semibold">New key in db{c.database}</h2>
          <p className="text-xs text-foreground-tertiary">
            The key gets its first part here. Add more parts after it opens.
          </p>
        </div>
        <div className="flex flex-wrap items-start gap-1.5 min-w-0">
          <Select
            label="Type"
            options={KINDS}
            value={kind}
            onChange={(next) => {
              setKind(next as Kind);
              setValues(firstValues(next as Kind));
              setError(null);
            }}
            selectSize="xs"
            className="w-28 shrink-0"
            onEscape={onClose}
          />
          <div className="flex-1 min-w-40">
            <Input
              label="Key"
              inputSize="xs"
              value={keyText}
              autoFocus
              title={keyText}
              error={errorOf('key')}
              onChange={(event) => {
                setKeyText(event.target.value);
                setError(null);
              }}
              onPaste={(event) =>
                pasteKeyName(event, (text) => {
                  setKeyText(text);
                  setError(null);
                })
              }
              onCopy={copyKeyName}
              onCut={copyKeyName}
              onKeyDown={onEscape}
            />
          </div>
        </div>
        {FIELDS[kind].map((field) =>
          field.multiline ? (
            <Textarea
              key={`${kind}-${field.name}`}
              label={field.label}
              textareaSize="xs"
              rows={6}
              value={values[field.name] ?? ''}
              error={errorOf(field.name)}
              onChange={(event) => {
                setValues({ ...values, [field.name]: event.target.value });
                setError(null);
              }}
              onKeyDown={onEscape}
            />
          ) : (
            <Input
              key={`${kind}-${field.name}`}
              label={field.label}
              inputSize="xs"
              value={values[field.name] ?? ''}
              error={errorOf(field.name)}
              onChange={(event) => {
                setValues({ ...values, [field.name]: event.target.value });
                setError(null);
              }}
              onKeyDown={onEscape}
            />
          )
        )}
        <RedisTtlField
          label="TTL (optional)"
          amount={amount}
          unit={unit}
          error={errorOf('ttl')}
          onAmount={(text) => {
            setAmount(text);
            setError(null);
          }}
          onUnit={setUnit}
          onEscape={onClose}
        />
        <RedisTtlPresets
          onPick={(nextAmount, nextUnit) => {
            setAmount(nextAmount);
            setUnit(nextUnit);
            setError(null);
          }}
        />
        {preview ? (
          <div className="flex flex-col gap-1 min-w-0" data-testid="redis-new-key-preview">
            <div className="text-xs text-foreground-secondary">Create sends</div>
            <pre className="m-0 rounded border border-border bg-background-secondary p-2 font-mono text-xs whitespace-pre-wrap break-all">
              {preview}
            </pre>
          </div>
        ) : null}
        {error?.at === 'form' ? (
          <div className="text-xs" style={{ color: 'var(--color-error)' }} role="alert">
            {error.text}
          </div>
        ) : null}
      </div>
      {/* Create and Cancel at the foot, in the pager's colours, as a value's own footer. */}
      <div
        className="border-t flex flex-wrap items-center gap-1.5 px-3 py-1.5"
        style={{
          borderColor: 'var(--color-section-resultViewer-paginationBorder)',
          backgroundColor: 'var(--color-section-resultViewer-paginationBackground)'
        }}
      >
        <Button type="submit" variant="primary" size="xs" disabled={busy}>
          Create
        </Button>
        <Button type="button" variant="ghost" size="xs" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
