import { afterEach, describe, expect, it } from 'bun:test';
import { ClickhouseServerError } from '@sidecar/providers/clickhouse/client/clickhouseErrors';
import {
  forgetSessionSecrets,
  holdSessionSecret,
  sessionSecret
} from '@sidecar/providers/postgresql/contract/postgresqlSessionSecrets';
import { PasswordRequiredError } from '@sidecar/providers/profile/sessionPasswords';
import {
  forgetTypedPassword,
  passwordRefusalOf,
  type RefusedTarget
} from '@sidecar/providers/sql/profile/sqlTypedPassword';

/** A refused typed password on any SQL open is forgotten and asked for again. */

const typed: RefusedTarget = {
  connectionId: 'pg-1',
  revision: 3,
  password: 'p1',
  passwordTyped: true
};
const stored: RefusedTarget = { connectionId: 'pg-1', revision: 3, password: 'saved' };
const chRefusal = () =>
  new ClickhouseServerError({
    code: 516,
    codeName: 'AUTHENTICATION_FAILED',
    message: 'Authentication failed',
    position: null
  });
const refused = Object.assign(new Error('password authentication failed'), { code: '28P01' });

function forgetter() {
  const calls: Array<[string, number, string | undefined]> = [];
  return {
    calls,
    forget: (connectionId: string, revision: number, value?: string) => {
      calls.push([connectionId, revision, value]);
      return true;
    }
  };
}

afterEach(() => forgetSessionSecrets('pg-1'));

describe('passwordRefusalOf', () => {
  it('forgets the refused typed value and gives PasswordRequiredError', () => {
    const { calls, forget } = forgetter();
    expect(passwordRefusalOf(forget)(refused, typed)).toBeInstanceOf(PasswordRequiredError);
    expect(calls).toEqual([['pg-1', 3, 'p1']]);
  });

  it("carries the first line of the server's refusal, for the prompt", () => {
    const { forget } = forgetter();
    const twoLines = Object.assign(
      new Error('password authentication failed for user "ana"\nDETAIL: x'),
      { code: '28P01' }
    );
    const answer = passwordRefusalOf(forget)(twoLines, typed) as PasswordRequiredError;
    expect(answer.refused).toBe('password authentication failed for user "ana"');
    expect(answer.message).toBe(
      'The server refused the password: password authentication failed for user "ana"'
    );
  });

  it('keeps the server refusal of a stored password, and forgets nothing', () => {
    const { calls, forget } = forgetter();
    expect(passwordRefusalOf(forget)(refused, stored)).toBe(refused);
    expect(calls).toEqual([]);
  });

  it('keeps the password on 28000, which never checked it: a pg_hba.conf reject', () => {
    const { calls, forget } = forgetter();
    const hba = Object.assign(new Error('no pg_hba.conf entry for host "10.0.0.5"'), {
      code: '28000'
    });
    expect(passwordRefusalOf(forget)(hba, typed)).toBe(hba);
    expect(calls).toEqual([]);
  });

  it('forgets nothing for another failure', () => {
    const { calls, forget } = forgetter();
    const other = Object.assign(new Error('no such database'), { code: '3D000' });
    expect(passwordRefusalOf(forget)(other, typed)).toBe(other);
    expect(calls).toEqual([]);
  });

  it('reads ClickHouse code 516 as a refusal', () => {
    const { calls, forget } = forgetter();
    expect(passwordRefusalOf(forget)(chRefusal(), typed)).toBeInstanceOf(PasswordRequiredError);
    expect(calls).toHaveLength(1);
  });
});

describe('the refusal of one value', () => {
  it('a late refusal of P1 keeps the P2 the user typed after it', () => {
    holdSessionSecret('pg-1', 3, 'database', 'p2');
    expect(passwordRefusalOf(forgetTypedPassword)(refused, typed)).toBeInstanceOf(
      PasswordRequiredError
    );
    expect(sessionSecret('pg-1', 3, 'database')).toBe('p2');
  });

  it('every lease of one failed probe asks again, also after the first one forgot it', () => {
    holdSessionSecret('pg-1', 3, 'database', 'p1');
    const map = passwordRefusalOf(forgetTypedPassword);
    const answers = [map(chRefusal(), typed), map(chRefusal(), typed), map(chRefusal(), typed)];
    for (const answer of answers) expect(answer).toBeInstanceOf(PasswordRequiredError);
    expect(sessionSecret('pg-1', 3, 'database')).toBeUndefined();
  });

  it('forgetTypedPassword forgets only the value named, or any value with none named', () => {
    holdSessionSecret('pg-1', 3, 'database', 'p1');
    expect(forgetTypedPassword('pg-1', 3, 'other')).toBe(false);
    expect(sessionSecret('pg-1', 3, 'database')).toBe('p1');
    expect(forgetTypedPassword('pg-1', 3, 'p1')).toBe(true);
    expect(sessionSecret('pg-1', 3, 'database')).toBeUndefined();
    expect(forgetTypedPassword('pg-1', 3)).toBe(false);
    holdSessionSecret('pg-1', 3, 'database', 'p3');
    expect(forgetTypedPassword('pg-1', 3)).toBe(true);
  });
});
