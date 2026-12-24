import {
  findNamedEarlierStage,
  nearestStageOperator,
  parseStageError
} from '@renderer/features/mongodbQuery/aggregationBuilder/stageError';
import { describe, expect, it } from 'vitest';

describe('parseStageError', () => {
  it('keeps HEAD’s wording when the executor sent no message', () => {
    for (const raw of [undefined, '', '   ']) {
      expect(parseStageError(raw)).toEqual({
        kind: 'server',
        label: 'Stage failed',
        headline: 'Unknown error',
        context: []
      });
    }
  });

  it('promotes the innermost cause and keeps the wrappers as context', () => {
    const parsed = parseStageError(
      'PlanExecutor error during aggregation :: caused by :: $add only supports numeric or date types, not string'
    );

    expect(parsed.headline).toBe('$add only supports numeric or date types, not string');
    expect(parsed.context).toEqual(['PlanExecutor error during aggregation']);
    expect(parsed.kind).toBe('server');
    expect(parsed.label).toBe('Stage failed');
  });

  it('walks a chain of any depth, outermost first', () => {
    const parsed = parseStageError('one :: caused by :: two :: caused by :: three');

    expect(parsed.headline).toBe('three');
    expect(parsed.context).toEqual(['one', 'two']);
  });

  it('lifts a JS error class into a badge and leaves the message clean', () => {
    const parsed = parseStageError("SyntaxError: Unexpected token '}'");

    expect(parsed.errorType).toBe('SyntaxError');
    expect(parsed.headline).toBe("Unexpected token '}'");
    expect(parsed.kind).toBe('syntax');
    expect(parsed.label).toBe('Stage body is invalid');
  });

  it('reads a cancelled preview as cancelled, not as a fault', () => {
    const parsed = parseStageError('Operation cancelled');

    expect(parsed.kind).toBe('cancelled');
    expect(parsed.label).toBe('Preview cancelled');
    // Nothing to advise: the user did this on purpose.
    expect(parsed.hint).toBeUndefined();
  });

  it('recognises the timeout, permission and memory families', () => {
    expect(parseStageError('Query timed out').kind).toBe('timeout');
    expect(parseStageError('operation exceeded time limit').kind).toBe('timeout');
    expect(parseStageError('not authorized on sales to execute command').kind).toBe('permission');
    expect(
      parseStageError(
        'PlanExecutor error during aggregation :: caused by :: Sort exceeded memory limit of 104857600 bytes'
      ).kind
    ).toBe('memory');

    for (const kind of ['timeout', 'permission', 'memory'] as const) {
      const raw = {
        timeout: 'Query timed out',
        permission: 'not authorized on sales to execute command',
        memory: 'exceeded memory limit'
      }[kind];
      expect(parseStageError(raw).hint).toBeTypeOf('string');
    }
  });

  it('suggests the stage the operator was probably meant to be', () => {
    expect(parseStageError("Unrecognized pipeline stage name: '$grup'").hint).toBe(
      '$grup is not a pipeline stage. Did you mean $group?'
    );
    expect(parseStageError("Unrecognized pipeline stage name: '$addFeilds'").hint).toBe(
      '$addFeilds is not a pipeline stage. Did you mean $addFields?'
    );
    // Nothing close enough to guess — say so without guessing.
    expect(parseStageError("Unrecognized pipeline stage name: '$frobnicate'").hint).toBe(
      '$frobnicate is not a pipeline stage — check the operator on this card.'
    );
  });

  it('advises on the expression, field-path and one-field-per-stage cases', () => {
    expect(parseStageError("Unrecognized expression '$sums'").hint).toContain('$sums');
    expect(
      parseStageError(
        "Invalid $addFields :: caused by :: FieldPath field names may not start with '$'."
      ).hint
    ).toContain('$getField');
    expect(
      parseStageError('A pipeline stage specification object must contain exactly one field.').hint
    ).toContain('one operator object');
    expect(parseStageError('ReferenceError: dbb is not defined').hint).toContain('shell helpers');
  });

  it('says nothing when there is nothing useful to say', () => {
    expect(parseStageError('$facet field must be an object').hint).toBeUndefined();
  });
});

describe('nearestStageOperator', () => {
  it('matches through case and small typos', () => {
    expect(nearestStageOperator('$Grup')).toBe('$group');
    expect(nearestStageOperator('$lookp')).toBe('$lookup');
  });

  it('returns nothing for a correctly spelled stage or a wild miss', () => {
    // A spelled-right operator means the failure was about something else.
    expect(nearestStageOperator('$group')).toBeUndefined();
    expect(nearestStageOperator('$frobnicate')).toBeUndefined();
  });
});

describe('findNamedEarlierStage', () => {
  const stages = (...ops: string[]) => ops.map((operator) => ({ operator, enabled: true }));

  it('names the one earlier stage whose operator the message names', () => {
    const prefix = stages('$match', '$group', '$sort');
    expect(
      findNamedEarlierStage("$group the field 'total' must be an accumulator object", prefix)
    ).toBe(1);
  });

  it('names nothing when the message is about the target itself, or names no stage', () => {
    expect(
      findNamedEarlierStage('$sort key ordering must be 1 or -1', stages('$match', '$sort'))
    ).toBeNull();
    expect(
      findNamedEarlierStage(
        '$add only supports numeric or date types',
        stages('$match', '$project')
      )
    ).toBeNull();
  });

  it('names nothing when it cannot be sure: two users, two names, or a skipped stage', () => {
    expect(
      findNamedEarlierStage('$match bad query', stages('$match', '$group', '$match', '$sort'))
    ).toBeNull();
    expect(
      findNamedEarlierStage('$group and $project disagree', stages('$group', '$project', '$sort'))
    ).toBeNull();
    const skipped = [
      { operator: '$group', enabled: false },
      { operator: '$sort', enabled: true }
    ];
    expect(findNamedEarlierStage('$group failed', skipped)).toBeNull();
  });
});
