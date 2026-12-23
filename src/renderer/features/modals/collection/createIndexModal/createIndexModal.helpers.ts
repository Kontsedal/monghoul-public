/**
 * Pure helpers for the create-index modal.
 *
 * `fieldPathOptions` is the autocomplete source, derived from `connectionTree.getDbSchemas`. The
 * controller holds the `createQuery` subscription and calls this to build the `availableFieldOptions`
 * computed; the pure derivation sits here, with its own test, so it keeps its coverage independent
 * of the controller.
 */
import { stringLiteral } from '@shared/codeLiterals';
import type { SchemaField } from '@shared/types';

export interface FieldPathOption {
  value: string;
  label: string;
  /** The sampled types, shown as secondary text in the dropdown. */
  description: string;
}

interface FlatField {
  path: string;
  types: string[];
}

/** Depth-first, so a parent is always listed immediately before its children. */
export function flattenFields(schemaFields: SchemaField[], prefix = ''): FlatField[] {
  const result: FlatField[] = [];
  for (const field of schemaFields) {
    const fieldPath = prefix ? `${prefix}.${field.name}` : field.name;
    result.push({ path: fieldPath, types: field.types });
    if (field.nested && field.nested.length > 0) {
      result.push(...flattenFields(field.nested, fieldPath));
    }
  }
  return result;
}

/** Every indexable path in one collection's sampled schema, dotted. */
export function fieldPathOptions(
  schemas: { collectionName: string; schema?: { fields?: SchemaField[] } | null }[] | undefined,
  collectionName: string
): FieldPathOption[] {
  const fields = schemas?.find((s) => s.collectionName === collectionName)?.schema?.fields;
  if (!fields) return [];
  return flattenFields(fields).map((field) => ({
    value: field.path,
    label: field.path,
    description: field.types.join(' | ')
  }));
}

/** A key as the shell writes it: bare when it is a name, else as a string literal. */
const shellKey = (key: string) => (/^[A-Za-z_$][\w$]*$/.test(key) ? key : stringLiteral(key));

/**
 * A value as the shell writes it, `{ name: 'x', collation: { locale: 'en' } }`: the style the
 * preview gives the keys, so the options read the same.
 */
export function shellText(value: unknown): string {
  // The literal is the value the window sends: a backslash or a quote in it is escaped.
  if (typeof value === 'string') return stringLiteral(value);
  if (Array.isArray(value)) return `[${value.map(shellText).join(', ')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return '{}';
    return `{ ${entries.map(([key, item]) => `${shellKey(key)}: ${shellText(item)}`).join(', ')} }`;
  }
  return String(value);
}

/** The parts of the preview's command, each as the shell writes it. */
export interface PreviewParts {
  collection: string;
  keys: string;
  options?: string;
}

/**
 * The preview's command in parts: the collection as a string literal and the keys
 * and the options by one writer, so `orders'archive` and `customer.name` read as the values the
 * window sends.
 */
export function previewParts(
  collection: string,
  keys: Record<string, number>,
  options: Record<string, unknown> | null
): PreviewParts {
  return {
    collection: stringLiteral(collection),
    keys: shellText(keys),
    ...(options ? { options: shellText(options) } : {})
  };
}

/** The preview's command as one text, as the view draws it. */
export function previewText(parts: PreviewParts): string {
  const options = parts.options ? `,\n  ${parts.options}` : '';
  return `db.collection(${parts.collection}).createIndex(\n  ${parts.keys}${options}\n)`;
}
