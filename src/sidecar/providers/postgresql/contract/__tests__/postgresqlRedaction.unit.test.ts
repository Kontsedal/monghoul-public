import { describe, expect, it } from 'bun:test';
import { redactSqlText } from '@sidecar/providers/postgresql/contract/postgresqlRedaction';

/**
 * A role's password in each literal form PostgreSQL reads: a standard string, an E string with an
 * escaped quote, a dollar string with or without a tag, a U& string, and an unfinished draft, which
 * keeps nothing of the password.
 */

describe('redactSqlText: role passwords', () => {
  it('hides the password in every literal form, and keeps the rest of the statement', () => {
    const cases: [string, string][] = [
      [
        "ALTER ROLE app PASSWORD 'TOPSECRET' VALID UNTIL 'infinity'",
        "ALTER ROLE app PASSWORD '[redacted]' VALID UNTIL 'infinity'"
      ],
      ["ALTER ROLE app PASSWORD 'TOP''SECRET'", "ALTER ROLE app PASSWORD '[redacted]'"],
      [String.raw`ALTER ROLE app PASSWORD E'TOP\'SECRET'`, "ALTER ROLE app PASSWORD '[redacted]'"],
      ['ALTER ROLE app PASSWORD $$TOPSECRET$$', "ALTER ROLE app PASSWORD '[redacted]'"],
      [
        'ALTER ROLE app PASSWORD $p$TOPSECRET$p$ LOGIN',
        "ALTER ROLE app PASSWORD '[redacted]' LOGIN"
      ],
      [
        "CREATE USER u ENCRYPTED PASSWORD U&'TOP\\0053ECRET'",
        "CREATE USER u ENCRYPTED PASSWORD '[redacted]'"
      ],
      // An unfinished draft keeps nothing of what follows.
      ["ALTER ROLE app PASSWORD 'TOPSECRET", "ALTER ROLE app PASSWORD '[redacted]'"],
      ['ALTER ROLE app PASSWORD $p$TOPSECRET', "ALTER ROLE app PASSWORD '[redacted]'"]
    ];
    for (const [text, redacted] of cases) {
      const out = redactSqlText(text);
      expect({ text, out }).toEqual({ text, out: redacted });
      expect(out).not.toContain('TOP');
      expect(out).not.toContain('SECRET');
    }
  });

  it('hides a password after a comment and every string joined to it', () => {
    const cases: [string, string][] = [
      ["ALTER ROLE app PASSWORD/**/'TOPSECRET'", "ALTER ROLE app PASSWORD '[redacted]'"],
      ["ALTER ROLE app PASSWORD /* note */ 'TOPSECRET'", "ALTER ROLE app PASSWORD '[redacted]'"],
      [
        "ALTER ROLE app PASSWORD /* a /* nested */ note */ 'TOPSECRET'",
        "ALTER ROLE app PASSWORD '[redacted]'"
      ],
      [
        "ALTER ROLE app PASSWORD -- note\n'TOPSECRET' LOGIN",
        "ALTER ROLE app PASSWORD '[redacted]' LOGIN"
      ],
      // PostgreSQL joins strings across a new line into one value; an unfinished one hides all.
      ["ALTER ROLE app PASSWORD 'TOP'\n'SECRET'", "ALTER ROLE app PASSWORD '[redacted]'"],
      ["ALTER ROLE app PASSWORD E'TOP'\n-- more\n'SECRET'", "ALTER ROLE app PASSWORD '[redacted]'"],
      ["ALTER ROLE app PASSWORD 'TOP'\n'SECRET", "ALTER ROLE app PASSWORD '[redacted]'"],
      // SQL inside SQL: the string that holds it and the rest of its statement go. The value can be
      // a later argument or a joined string.
      [
        "SELECT dblink_exec('c', 'ALTER ROLE app PASSWORD ''TOPSECRET''')",
        "SELECT dblink_exec('c', '[redacted]'"
      ],
      ["DO $$BEGIN EXECUTE 'ALTER ROLE app PASSWORD ''TOPSECRET'''; END$$", "DO '[redacted]'"],
      [
        "SELECT dblink_exec('ALTER ROLE x PASSWORD ' || quote_literal('TOPSECRET')); SELECT 1",
        "SELECT dblink_exec('[redacted]'; SELECT 1"
      ],
      [
        "SELECT dblink_exec(format('ALTER ROLE %I PASSWORD %L', 'x', 'TOPSECRET'))",
        "SELECT dblink_exec(format('[redacted]'"
      ],
      [
        "DO $$ BEGIN EXECUTE format('ALTER ROLE x PASSWORD %L', 'TOPSECRET'); END $$",
        "DO '[redacted]'"
      ],
      [
        "SELECT dblink_exec('ALTER ROLE x PASSWORD '''||'TOPSECRET'||'''')",
        "SELECT dblink_exec('[redacted]'"
      ],
      // PASSWORD at a string's end with no blank.
      [
        "SELECT dblink_exec('ALTER ROLE x PASSWORD' || ' ' || quote_literal('TOPSECRET'))",
        "SELECT dblink_exec('[redacted]'"
      ],
      [
        "SELECT dblink_exec($q$ALTER ROLE x PASSWORD$q$ || ' ' || quote_literal('TOPSECRET'))",
        "SELECT dblink_exec('[redacted]'"
      ],
      [
        "SELECT dblink_exec('ALTER ROLE x PASSWORD' || ' ''TOPSECRET''')",
        "SELECT dblink_exec('[redacted]'"
      ],
      [
        "SELECT dblink_exec(concat('ALTER ROLE x PASSWORD', ' ', quote_literal('TOPSECRET')))",
        "SELECT dblink_exec(concat('[redacted]'"
      ],
      // The ROLE in an earlier string of the statement.
      [
        "SELECT dblink_exec('ALTER ROLE x' || ' PASSWORD' || ' ' || quote_literal('TOPSECRET'))",
        "SELECT dblink_exec('ALTER ROLE x' || '[redacted]'"
      ],
      [
        "SELECT dblink_exec('ALTER ROLE ' || quote_ident('x') || ' PASSWORD' || ' ''TOPSECRET''')",
        "SELECT dblink_exec('ALTER ROLE ' || quote_ident('x') || '[redacted]'"
      ],
      [
        "SELECT dblink_exec($a$ALTER ROLE x$a$ || $b$ PASSWORD$b$ || ' ' || quote_literal('TOPSECRET'))",
        "SELECT dblink_exec($a$ALTER ROLE x$a$ || '[redacted]'"
      ],
      [
        "SELECT dblink_exec(concat('ALTER ROLE x', ' PASSWORD', ' ', quote_literal('TOPSECRET')))",
        "SELECT dblink_exec(concat('ALTER ROLE x', '[redacted]'"
      ],
      // The memory ends at the statement's end: a later statement's plain word stays.
      ["SELECT 'ROLE'; SELECT 'my password'", "SELECT 'ROLE'; SELECT 'my password'"],
      // The role word in no string: a joined PASSWORD string hides the rest.
      [
        "SELECT dblink_exec('ALTER ' || kind || ' x' || ' PASSWORD' || ' ''TOPSECRET''')",
        "SELECT dblink_exec('ALTER ' || kind || ' x' || '[redacted]'"
      ],
      [
        "SELECT dblink_exec(concat('ALTER ', kind, ' x', ' PASSWORD ', quote_literal('TOPSECRET')))",
        "SELECT dblink_exec(concat('ALTER ', kind, ' x', '[redacted]'"
      ],
      [
        "SELECT dblink_exec('ALTER ' || kind || $q$ x PASSWORD$q$ || ' ''TOPSECRET''')",
        "SELECT dblink_exec('ALTER ' || kind || '[redacted]'"
      ],
      // The word alone as a list item, and a PASSWORD string that joins nothing, stay.
      [
        "SELECT * FROM t WHERE k IN ('password', 'token') AND v = 'x'",
        "SELECT * FROM t WHERE k IN ('password', 'token') AND v = 'x'"
      ],
      ["SELECT 'reset password' AS note, 1", "SELECT 'reset password' AS note, 1"],
      // The word alone in a joining call or after a `||` joins its value.
      [
        "SELECT concat('ALTER ', kind, ' x ', 'PASSWORD', ' ', '''TOPSECRET''') FROM actions",
        "SELECT concat('ALTER ', kind, ' x ', '[redacted]'"
      ],
      [
        "SELECT CONCAT_WS(' ', 'ALTER ROLE x', $$password$$, quote_literal('TOPSECRET'))",
        "SELECT CONCAT_WS(' ', 'ALTER ROLE x', '[redacted]'"
      ],
      [
        "SELECT format('%s %s', 'ALTER ' || kind || ' x ' || 'PASSWORD', quote_literal('TOPSECRET'))",
        "SELECT format('%s %s', 'ALTER ' || kind || ' x ' || '[redacted]'"
      ],
      // A list item in a call's brackets stays; a select list item joins nothing.
      [
        "SELECT concat(k IN ('password', 'token'), 'x') FROM t",
        "SELECT concat(k IN ('password', 'token'), 'x') FROM t"
      ],
      ["SELECT 'reset password', 1", "SELECT 'reset password', 1"],
      // The word alone one bracket deeper, or in a call that joins under another name, joins its
      // value too; only an IN list keeps it as a list item.
      [
        "SELECT concat('ALTER ', kind, ' x ', ('PASSWORD'), ' ', '''TOPSECRET''') FROM actions",
        "SELECT concat('ALTER ', kind, ' x ', ('[redacted]'"
      ],
      [
        "SELECT concat('ALTER ', kind, ' x ', upper('password'), ' ', '''TOPSECRET''') FROM actions",
        "SELECT concat('ALTER ', kind, ' x ', upper('[redacted]'"
      ],
      [
        "SELECT format('ALTER %s x %s %L', kind, 'PASSWORD', 'TOPSECRET') FROM actions",
        "SELECT format('ALTER %s x %s %L', kind, '[redacted]'"
      ],
      [
        "SELECT array_to_string(ARRAY['ALTER', kind, 'x', 'PASSWORD', '''TOPSECRET'''], ' ') FROM actions",
        "SELECT array_to_string(ARRAY['ALTER', kind, 'x', '[redacted]'"
      ],
      [
        "SELECT * FROM t WHERE k NOT IN ('token', 'password') AND (v = 'password' OR v = 'x')",
        "SELECT * FROM t WHERE k NOT IN ('token', 'password') AND (v = 'password' OR v = 'x')"
      ],
      // A cast, a CASE or a bracket between the word and its joined value: the mark goes with
      // the expression that holds it.
      [
        "SELECT concat('ALTER ', kind, ' x ', 'PASSWORD'::text, ' ', '''TOPSECRET''') FROM actions",
        "SELECT concat('ALTER ', kind, ' x ', '[redacted]'"
      ],
      [
        "SELECT concat('ALTER ', kind, ' x ', CAST('PASSWORD' AS text), ' ', '''TOPSECRET''') FROM actions",
        "SELECT concat('ALTER ', kind, ' x ', CAST('[redacted]'"
      ],
      [
        "SELECT concat('ALTER ', kind, ' x ', CASE WHEN true THEN 'PASSWORD' END, ' ', '''TOPSECRET''') FROM actions",
        "SELECT concat('ALTER ', kind, ' x ', CASE WHEN true THEN '[redacted]'"
      ],
      [
        "SELECT concat('ALTER ', kind, ' x ', CASE WHEN a = 1 THEN 'PASSWORD' WHEN b AND c THEN '' END, ' ', '''TOPSECRET''')",
        "SELECT concat('ALTER ', kind, ' x ', CASE WHEN a = 1 THEN '[redacted]'"
      ],
      [
        "SELECT 'ALTER ' || kind || ' x ' || ('PASSWORD'::text) || ' ' || '''TOPSECRET'''",
        "SELECT 'ALTER ' || kind || ' x ' || ('[redacted]'"
      ],
      // A list item, a condition or a select list item with a cast still joins nothing.
      [
        "SELECT * FROM t WHERE k IN ('password'::text, 'token') AND n = a || b",
        "SELECT * FROM t WHERE k IN ('password'::text, 'token') AND n = a || b"
      ],
      [
        "SELECT * FROM t WHERE (v = 'password') AND n = a || b",
        "SELECT * FROM t WHERE (v = 'password') AND n = a || b"
      ],
      ["SELECT 'reset password'::text, 1", "SELECT 'reset password'::text, 1"],
      ["SELECT CASE WHEN x THEN 'password' END, 1", "SELECT CASE WHEN x THEN 'password' END, 1"]
    ];
    for (const [text, redacted] of cases) {
      const out = redactSqlText(text);
      expect({ text, out }).toEqual({ text, out: redacted });
    }
  });

  it('reads PASSWORD only as a keyword: inside a string, a comment or a quoted name it is text', () => {
    for (const text of [
      "SELECT 'my password' AS word, 'x' AS y",
      "SELECT 1 -- the password 'x'\nFROM t",
      'SELECT "password" FROM users WHERE "password" IS NULL'
    ]) {
      expect(redactSqlText(text)).toBe(text);
    }
  });

  it('keeps PASSWORD NULL and a plain read', () => {
    expect(redactSqlText('ALTER ROLE app PASSWORD NULL')).toBe('ALTER ROLE app PASSWORD NULL');
    expect(redactSqlText("SELECT 'password' AS word")).toBe("SELECT 'password' AS word");
  });

  it('reads a long text with many PASSWORD words in linear time', () => {
    const text = "ALTER ROLE a PASSWORD 'x'; ".repeat(20_000);
    const started = performance.now();
    const out = redactSqlText(text);
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(out).not.toContain("'x'");
  });
});
