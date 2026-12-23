import { checkStageBody } from '@renderer/features/mongodbQuery/aggregationBuilder/stageCard/stageBodyCheck';
import { describe, expect, it } from 'vitest';

/**
 * The row checks more than the syntax: an empty body or `$limit: {}` is refused here, before the
 * server rejects it.
 */
describe('checkStageBody', () => {
  it('passes the bodies the stage templates start with', () => {
    expect(checkStageBody('$match', '{\n  \n}')).toBeNull();
    expect(checkStageBody('$limit', '20')).toBeNull();
    expect(checkStageBody('$skip', '0')).toBeNull();
    expect(checkStageBody('$count', '"total"')).toBeNull();
    expect(checkStageBody('$unset', '["password", "secret"]')).toBeNull();
    expect(checkStageBody('$unwind', '"$items"')).toBeNull();
    expect(checkStageBody('$out', '"archive"')).toBeNull();
  });

  it('says a body with no value is empty', () => {
    for (const body of ['', '   ', '// later']) {
      expect(checkStageBody('$match', body), body).toEqual({
        label: 'Empty',
        message: '$match needs a value.'
      });
    }
  });

  it('reports a syntax error with the parser message', () => {
    expect(checkStageBody('$match', '{ a: }')?.label).toBe('Syntax error');
  });

  it('accepts a body that ends in a line comment', () => {
    // `return ({ a: 1 } // note)`: the comment swallowed the `)`, so the row said Syntax error.
    expect(checkStageBody('$match', '{ a: 1 } // note')).toBeNull();
    expect(checkStageBody('$match', '// paid only\n{ paid: true }')).toBeNull();
  });

  it('names the kind of value an operator takes', () => {
    expect(checkStageBody('$limit', '{}')).toEqual({
      label: 'Wrong type',
      message: '$limit takes a number.'
    });
    expect(checkStageBody('$match', '"paid"')?.message).toBe('$match takes an object.');
    expect(checkStageBody('$unset', '{ a: 1 }')?.message).toBe(
      '$unset takes a string or an array.'
    );
    expect(checkStageBody('$count', '5')?.message).toBe('$count takes a string.');
  });

  it('applies the number rules of $limit and $skip', () => {
    expect(checkStageBody('$limit', '0')?.message).toBe('$limit takes a whole number above 0.');
    expect(checkStageBody('$limit', '2.5')?.message).toBe('$limit takes a whole number above 0.');
    expect(checkStageBody('$skip', '-1')?.message).toBe('$skip takes a whole number of 0 or more.');
    expect(checkStageBody('$limit', '1e3')).toBeNull();
  });

  it('passes a value it cannot read without running it', () => {
    // A variable from the code before the pipeline, a call, an expression, a joined string.
    for (const [operator, body] of [
      ['$match', 'filter'],
      ['$limit', 'NumberInt(5)'],
      ['$limit', 'pageSize * 2'],
      ['$count', '"a" + "b"'],
      ['$match', '{ a: 1 }.b']
    ] as const) {
      expect(checkStageBody(operator, body), body).toBeNull();
    }
  });

  it('leaves an operator the catalog does not know to the server', () => {
    expect(checkStageBody('$custom', '5')).toBeNull();
  });
});
