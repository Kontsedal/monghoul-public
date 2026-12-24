import {
  ACTION_OPTIONS,
  DEFAULT_VALIDATOR,
  formFromServer,
  hasRules,
  jsonErrorOf,
  LEVEL_OPTIONS
} from '@renderer/features/modals/collection/validationRulesModal/validationRulesModal.helpers';
import type { CollectionValidation } from '@renderer/features/modals/collection/validationRulesModal/validationRulesModal.types';
import { describe, expect, it } from 'vitest';

const server = (over: Partial<CollectionValidation>): CollectionValidation =>
  ({
    validator: {},
    validationLevel: 'off',
    validationAction: 'error',
    ...over
  }) as CollectionValidation;

describe('constants', () => {
  it('ships a template that parses', () => {
    expect(() => JSON.parse(DEFAULT_VALIDATOR)).not.toThrow();
    expect(JSON.parse(DEFAULT_VALIDATOR)).toHaveProperty('$jsonSchema');
  });

  it('offers the three MongoDB validation levels and two actions', () => {
    expect(LEVEL_OPTIONS.map((option) => option.value)).toEqual(['strict', 'moderate', 'off']);
    expect(ACTION_OPTIONS.map((option) => option.value)).toEqual(['error', 'warn']);
  });
});

describe('hasRules', () => {
  it('treats an empty object, null and undefined as no rules', () => {
    expect(hasRules({})).toBe(false);
    expect(hasRules(null)).toBe(false);
    expect(hasRules(undefined)).toBe(false);
  });

  it('is true once the validator has a key', () => {
    expect(hasRules({ $jsonSchema: { bsonType: 'object' } })).toBe(true);
  });
});

describe('formFromServer', () => {
  it('is the off/error/blank default before the query resolves', () => {
    expect(formFromServer(null)).toEqual({
      validationLevel: 'off',
      validationAction: 'error',
      validatorJSON: ''
    });
  });

  it('pretty-prints the validator and carries level and action across', () => {
    const form = formFromServer(
      server({
        validator: { $jsonSchema: { bsonType: 'object' } },
        validationLevel: 'strict',
        validationAction: 'warn'
      })
    );
    expect(form.validationLevel).toBe('strict');
    expect(form.validationAction).toBe('warn');
    expect(form.validatorJSON).toBe(
      JSON.stringify({ $jsonSchema: { bsonType: 'object' } }, null, 2)
    );
  });

  it('leaves the textarea blank for an empty validator', () => {
    expect(formFromServer(server({ validator: {} })).validatorJSON).toBe('');
    expect(formFromServer(server({ validator: null as never })).validatorJSON).toBe('');
  });
});

describe('jsonErrorOf', () => {
  it('is null for valid JSON', () => {
    expect(jsonErrorOf('{"a":1}')).toBe(null);
  });

  it('is null for blank or whitespace-only text', () => {
    expect(jsonErrorOf('')).toBe(null);
    expect(jsonErrorOf('   \n ')).toBe(null);
  });

  it('reports the parser message for broken JSON', () => {
    expect(jsonErrorOf('{invalid')).toBeTruthy();
  });
});
