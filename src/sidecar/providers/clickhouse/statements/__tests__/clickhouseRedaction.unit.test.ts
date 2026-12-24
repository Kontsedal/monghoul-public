import { describe, expect, it } from 'bun:test';
import {
  clickhouseSecrets,
  redactClickhouseText
} from '@sidecar/providers/clickhouse/statements/clickhouseRedaction';
import { hideSecrets } from '@sidecar/providers/profile/secretText';

/**
 * ClickHouse's redaction before the activity log keeps a statement: the string arguments of a
 * function or engine that reaches another server, the string after IDENTIFIED BY or PASSWORD, a
 * secret setting and a URL's user and password go; everything else, comments and quoted names
 * included, stays as typed.
 */

describe("ClickHouse's redaction", () => {
  it("blanks a remote function's string arguments, keeps the rest of the statement", () => {
    expect(
      redactClickhouseText(
        "SELECT * FROM mysql('db.example:3306', 'shop', 'orders', 'app', 'Sup3r''secret') WHERE x = 'keep'"
      )
    ).toBe(
      "SELECT * FROM mysql('[redacted]', '[redacted]', '[redacted]', '[redacted]', '[redacted]') WHERE x = 'keep'"
    );
    expect(
      redactClickhouseText("SELECT count() FROM S3('https://b/x.csv', 'AKIA', 'k\\'ey', 'CSV')")
    ).toBe("SELECT count() FROM S3('[redacted]', '[redacted]', '[redacted]', '[redacted]')");
    // Nested brackets inside the call are its arguments too.
    expect(redactClickhouseText("SELECT * FROM remote('h', db.t, 'u', concat('p', 'w'))")).toBe(
      "SELECT * FROM remote('[redacted]', db.t, '[redacted]', concat('[redacted]', '[redacted]'))"
    );
  });

  it('blanks IDENTIFIED BY, PASSWORD and secret settings; and a URL user and password', () => {
    expect(redactClickhouseText("CREATE USER bob IDENTIFIED WITH sha256_password BY 'pw'")).toBe(
      "CREATE USER bob IDENTIFIED WITH sha256_password BY '[redacted]'"
    );
    expect(redactClickhouseText("ALTER USER bob IDENTIFIED BY 'pw'")).toBe(
      "ALTER USER bob IDENTIFIED BY '[redacted]'"
    );
    expect(
      redactClickhouseText(
        "CREATE DICTIONARY d (id UInt64) PRIMARY KEY id SOURCE(CLICKHOUSE(USER 'u' PASSWORD 'pw'))"
      )
    ).toBe(
      "CREATE DICTIONARY d (id UInt64) PRIMARY KEY id SOURCE(CLICKHOUSE(USER 'u' PASSWORD '[redacted]'))"
    );
    expect(redactClickhouseText("SELECT 1 FROM t WHERE note = 'see https://ann:pw@host/x'")).toBe(
      "SELECT 1 FROM t WHERE note = 'see https://[redacted]@host/x'"
    );
    expect(redactClickhouseText("CREATE NAMED COLLECTION c AS secret_access_key = 'sk'")).toBe(
      "CREATE NAMED COLLECTION c AS secret_access_key = '[redacted]'"
    );
  });

  it('hides a joined PASSWORD string when the role word is in no string', () => {
    expect(
      redactClickhouseText(
        "SELECT 'ALTER ' || kind || ' x' || ' PASSWORD' || ' ''s3cretVALUE''' FROM kinds"
      )
    ).toBe("SELECT 'ALTER ' || kind || ' x' || '[redacted]'");
    expect(
      redactClickhouseText(
        "SELECT concat('ALTER ', kind, ' x PASSWORD ', quoteString('s3cretVALUE')) FROM kinds"
      )
    ).toBe("SELECT concat('ALTER ', kind, '[redacted]'");
    // A list item that is the word alone stays.
    const plain = "SELECT name FROM system.settings WHERE name IN ('password', 'user')";
    expect(redactClickhouseText(plain)).toBe(plain);
    // The word alone as an argument of a joining call joins its value.
    expect(
      redactClickhouseText(
        "SELECT concat('ALTER ', kind, ' x ', 'PASSWORD', ' ', '''s3cretVALUE''') FROM kinds"
      )
    ).toBe("SELECT concat('ALTER ', kind, ' x ', '[redacted]'");
    expect(
      redactClickhouseText(
        "SELECT concatWithSeparator(' ', 'ALTER USER x', 'password', quoteString('s3cretVALUE'))"
      )
    ).toBe("SELECT concatWithSeparator(' ', 'ALTER USER x', '[redacted]'");
  });

  it('hides a PASSWORD string that a cast or a CASE holds before it joins', () => {
    for (const [held, shown] of [
      ["'PASSWORD'::String", "'[redacted]'"],
      ["CAST('PASSWORD' AS String)", "CAST('[redacted]'"],
      ["CASE WHEN true THEN 'PASSWORD' END", "CASE WHEN true THEN '[redacted]'"]
    ]) {
      expect(
        redactClickhouseText(
          `SELECT concat('ALTER ', kind, ' x ', ${held}, ' ', '''s3cretVALUE''') FROM kinds`
        )
      ).toBe(`SELECT concat('ALTER ', kind, ' x ', ${shown}`);
    }
    const plain = "SELECT name FROM system.settings WHERE name IN ('password', 'user')";
    expect(redactClickhouseText(plain)).toBe(plain);
  });

  it('keeps comments, quoted names and a column named like a function', () => {
    const text = "-- mysql('h','u','p')\nSELECT `s3`, \"mysql\" FROM t WHERE s3 = 'x'";
    expect(redactClickhouseText(text)).toBe(text);
  });

  it('blanks a quoted call name, every credential family, and each method of IDENTIFIED', () => {
    // Both servers take a quoted function name.
    expect(redactClickhouseText("SELECT * FROM `mysql`('host','db','t','user','SECRET')")).toBe(
      "SELECT * FROM `mysql`('[redacted]','[redacted]','[redacted]','[redacted]','[redacted]')"
    );
    expect(redactClickhouseText("SELECT * FROM \"s3\"('https://b/x', 'AKIA', 'SECRET')")).toBe(
      "SELECT * FROM \"s3\"('[redacted]', '[redacted]', '[redacted]')"
    );
    for (const name of ['icebergS3', 'deltaLakeS3', 'icebergAzure', 'azureQueue', 'hudiCluster']) {
      expect(
        redactClickhouseText(
          `SELECT * FROM ${name}('https://b/x?X-Amz-Signature=s', 'k', 'SECRET')`
        )
      ).toBe(`SELECT * FROM ${name}('[redacted]', '[redacted]', '[redacted]')`);
    }
    expect(
      redactClickhouseText(
        "CREATE TABLE q (a String) ENGINE = S3Queue('https://b/*', 'AKIA', 'SECRET', 'CSV')"
      )
    ).toBe(
      "CREATE TABLE q (a String) ENGINE = S3Queue('[redacted]', '[redacted]', '[redacted]', '[redacted]')"
    );
    expect(
      redactClickhouseText(
        "CREATE USER bob IDENTIFIED WITH sha256_password BY 'FIRST', sha256_password BY 'SECRET'"
      )
    ).toBe(
      "CREATE USER bob IDENTIFIED WITH sha256_password BY '[redacted]', sha256_password BY '[redacted]'"
    );
  });

  it('names the secret values of a request, which an error has hidden even in prose', () => {
    const text =
      "SELECT * FROM mysql('host','db','t','user','S3cr''et') WHERE note = 'https://ann:pw1@h/x'";
    expect(clickhouseSecrets(text)).toEqual(
      expect.arrayContaining(["S3cr''et", "S3cr'et", 'host', 'user', 'ann:pw1'])
    );
    // A one-letter value would hide that letter everywhere.
    expect(clickhouseSecrets("SELECT * FROM mysql('h','d','t','u','p')")).toEqual([]);
    // A text the tokenizer cannot read has no known secrets.
    expect(clickhouseSecrets("SELECT 'a")).toBeNull();
    const error = "Can't connect. In scope SELECT * FROM mysql('host','db','t','user','S3cr'et')";
    const hidden = hideSecrets(error, clickhouseSecrets(text) ?? []);
    expect(hidden).not.toContain('S3cr');
    expect(hidden).toContain("Can't connect.");
  });

  it('blanks paimon, bigquery, any table function it does not know, headers, keys and SALT', () => {
    expect(redactClickhouseText("SELECT * FROM paimonS3('https://b/x','AKIA','SECRET')")).toBe(
      "SELECT * FROM paimonS3('[redacted]','[redacted]','[redacted]')"
    );
    // A function in a table's place that the list does not name has its strings blanked.
    expect(redactClickhouseText("SELECT * FROM someNewSource('k', 'SECRET')")).toBe(
      "SELECT * FROM someNewSource('[redacted]', '[redacted]')"
    );
    // A function that takes no credential keeps its strings.
    expect(redactClickhouseText("SELECT * FROM format(CSV, 'a,b') JOIN numbers(3) USING n")).toBe(
      "SELECT * FROM format(CSV, 'a,b') JOIN numbers(3) USING n"
    );
    expect(
      redactClickhouseText(
        "CREATE DICTIONARY d (id UInt64) PRIMARY KEY id SOURCE(HTTP(url 'http://h/x' format 'TSV' headers(header(name 'Authorization' value 'Bearer SECRET'))))"
      )
    ).not.toContain('SECRET');
    expect(
      redactClickhouseText(
        "CREATE NAMED COLLECTION c AS account_key = 'SECRET', connection_string = 'S2'"
      )
    ).toBe(
      "CREATE NAMED COLLECTION c AS account_key = '[redacted]', connection_string = '[redacted]'"
    );
    expect(
      redactClickhouseText("CREATE USER u IDENTIFIED WITH sha256_hash BY 'HASH' SALT 'SALTY'")
    ).toBe("CREATE USER u IDENTIFIED WITH sha256_hash BY '[redacted]' SALT '[redacted]'");
  });

  it("hides a secret where the server's echo stops inside it, and keeps a common word in the prose", () => {
    const secrets =
      clickhouseSecrets(
        "SELECT * FROM mysql('host:3306', 'user', 't', 'user', 'TOPSECRETPASSWORD')"
      ) ?? [];
    const cut =
      "Code: 62. Syntax error: SELECT * FROM mysql('host:3306', 'user', 't', 'user', 'TOPSECRETPASSWOR...";
    const hidden = hideSecrets(cut, secrets);
    expect(hidden).not.toContain('TOPSECRET');
    expect(hidden).toContain("'[redacted]...");
    // A cut at the end of the message too.
    expect(hideSecrets("near 'TOPSECR", secrets)).toBe("near '[redacted]");
    // The quoted 'user' is hidden; the word user in the prose stays.
    expect(hideSecrets("Access denied for user. In scope mysql('user')", ['user'])).toBe(
      "Access denied for user. In scope mysql('[redacted]')"
    );
  });

  it('blanks an unknown family after a comma of a FROM list, ENGINE with no =, and CREATE TABLE AS', () => {
    expect(
      redactClickhouseText("SELECT * FROM t1, newFamily('h', 'u', 'NEWSECRET')")
    ).not.toContain('NEWSECRET');
    expect(
      redactClickhouseText("CREATE TABLE t ENGINE NewEngine('h', 'NEWSECRET') ORDER BY tuple()")
    ).not.toContain('NEWSECRET');
    expect(redactClickhouseText("CREATE TABLE t AS newFamily('h', 'NEWSECRET')")).not.toContain(
      'NEWSECRET'
    );
    // A function after a comma of the select list keeps its strings.
    expect(redactClickhouseText("SELECT concat('a', 'b'), lower('X') FROM t")).toBe(
      "SELECT concat('a', 'b'), lower('X') FROM t"
    );
  });

  it('hides a cut inside a URL user information', () => {
    const secrets = clickhouseSecrets("SELECT 1 WHERE note = 'https://ann:SECRETPW1@h/x'") ?? [];
    expect(hideSecrets("Syntax error: ... note = 'https://ann:SECRE...", secrets)).not.toContain(
      'ann:SECRE'
    );
  });

  it('reads the escapes of a secret value', () => {
    expect(clickhouseSecrets("SELECT * FROM mysql('h', 'd', 't', 'u', '\\x41b\\ncd')")).toEqual(
      expect.arrayContaining(['Ab\ncd'])
    );
  });

  it('a text the tokenizer cannot read loses every string', () => {
    expect(redactClickhouseText("SELECT 'a' FROM mysql('h', 'p")).toBe(
      "SELECT '[redacted]' FROM mysql('[redacted]', '[redacted]'"
    );
  });
});
