-- The PostgreSQL fixture's seed. The image runs it once, as monghoul_admin, in the database
-- monghoul_provider_test, on a fresh tmpfs data directory. The PostgreSQL harness also runs it.
-- The roles are test setup, not roles the app makes.

CREATE ROLE monghoul_reader LOGIN PASSWORD 'monghoul-fixture-reader';
CREATE ROLE monghoul_writer LOGIN PASSWORD 'monghoul-fixture-writer';
-- Only the cases that need a PgBouncer pool no other case uses log in as this role.
CREATE ROLE monghoul_pool LOGIN PASSWORD 'monghoul-fixture-pool';

-- The marker a test reads to know the seed ran.
CREATE TABLE fixture_info (key text PRIMARY KEY, value text NOT NULL);
INSERT INTO fixture_info VALUES ('seed', 'p00');

-- 50,000 rows for the bounded write collector.
CREATE TABLE write_target (id integer PRIMARY KEY, v integer NOT NULL, pad text NOT NULL);
INSERT INTO write_target
  SELECT g, g, repeat('x', 100) FROM generate_series(1, 50000) AS g;

-- MERGE on 15 and 18.
CREATE TABLE merge_target (id integer PRIMARY KEY, v integer NOT NULL);
CREATE TABLE merge_source (id integer PRIMARY KEY, v integer NOT NULL);
INSERT INTO merge_target VALUES (1, 10), (2, 20);
INSERT INTO merge_source VALUES (1, 11), (3, 33);

-- A deferred foreign key that fails at COMMIT.
CREATE TABLE deferred_parent (id integer PRIMARY KEY);
CREATE TABLE deferred_child (
  id integer PRIMARY KEY,
  parent_id integer NOT NULL REFERENCES deferred_parent (id) DEFERRABLE INITIALLY DEFERRED
);

-- Commits that a second session observes, the lost COMMIT reply included. Each case writes its
-- own key.
CREATE TABLE commit_log (id text PRIMARY KEY, at timestamptz NOT NULL DEFAULT now());

GRANT SELECT ON ALL TABLES IN SCHEMA public TO monghoul_reader, monghoul_writer;
GRANT INSERT, UPDATE, DELETE ON write_target, merge_target, merge_source, deferred_parent,
  deferred_child, commit_log TO monghoul_writer;

-- The catalog.
-- Equal names in two schemas, names with a dot, a space, a double quote, mixed case and Unicode,
-- every kind the catalog lists, routine overloads with quoted and user-defined input types, more
-- than 200 tables before the first view of a schema, partial grants, and a second database that
-- the reader cannot connect to.

-- USAGE on the schema `catalog` and no SELECT on any of its tables.
CREATE ROLE monghoul_partial LOGIN PASSWORD 'monghoul-fixture-partial';

CREATE TABLE public.orders (id integer PRIMARY KEY, total numeric NOT NULL);
INSERT INTO public.orders VALUES (1, 10.50), (2, 20);
CREATE SCHEMA sales;
CREATE TABLE sales.orders (id integer PRIMARY KEY, region text NOT NULL);
INSERT INTO sales.orders VALUES (1, 'north');

CREATE SCHEMA "a.b";
CREATE TABLE "a.b"."has space ""and quote""" (id integer);
CREATE SCHEMA "MiXeD";
CREATE TABLE "MiXeD"."Orders" (id integer);
CREATE TABLE "MiXeD"."orders" (id integer);
CREATE TABLE "MiXeD"."Ünïcode ✓" (id integer);
-- A user schema whose name starts like a system one; only `pg_` names are hidden.
CREATE SCHEMA pgdata;
CREATE TABLE pgdata.t (id integer);
-- No grant to the reader: the reader does not see this schema.
CREATE SCHEMA hidden;
CREATE TABLE hidden.t (id integer);

CREATE SCHEMA catalog;
CREATE TABLE catalog.plain (id integer PRIMARY KEY, secret text, visible text);
CREATE VIEW catalog.plain_view AS SELECT id FROM catalog.plain;
CREATE MATERIALIZED VIEW catalog.plain_mat AS SELECT id FROM catalog.plain;
CREATE TABLE catalog.parted (id integer, at date) PARTITION BY RANGE (at);
CREATE TABLE catalog.parted_2026 PARTITION OF catalog.parted
  FOR VALUES FROM ('2026-01-01') TO ('2027-01-01');
-- Only the column grant reaches the reader (has_any_column_privilege).
CREATE TABLE catalog.columns_only (id integer, secret text);
CREATE SEQUENCE catalog.counter START 7 INCREMENT 3;
CREATE TYPE catalog.mood AS ENUM ('sad', 'ok', 'happy');
CREATE DOMAIN catalog.positive AS integer CHECK (VALUE > 0);
CREATE TYPE catalog.pair AS (a integer, b text);
CREATE TYPE catalog."Quoted Type" AS ENUM ('x');
CREATE FUNCTION catalog.area(integer) RETURNS integer
  LANGUAGE sql IMMUTABLE AS 'SELECT $1 * $1';
CREATE FUNCTION catalog.area(integer, integer) RETURNS integer
  LANGUAGE sql IMMUTABLE AS 'SELECT $1 * $2';
CREATE FUNCTION catalog.area(catalog."Quoted Type") RETURNS integer
  LANGUAGE sql IMMUTABLE AS 'SELECT 1';
CREATE FUNCTION catalog.area(integer[], catalog.pair) RETURNS integer
  LANGUAGE sql IMMUTABLE AS 'SELECT 2';
CREATE FUNCTION catalog.no_args() RETURNS integer LANGUAGE sql AS 'SELECT 1';
-- EXECUTE revoked: the reader does not list it.
CREATE FUNCTION catalog.denied() RETURNS integer LANGUAGE sql AS 'SELECT 1';
REVOKE EXECUTE ON FUNCTION catalog.denied() FROM PUBLIC;
CREATE PROCEDURE catalog.touch(integer) LANGUAGE sql AS 'SELECT 1';
-- A procedure's OUT parameter is not in `proargtypes`: its input types are (integer).
CREATE PROCEDURE catalog.touch_out(IN a integer, OUT b integer)
  LANGUAGE plpgsql AS $$ BEGIN b := a; END $$;
-- An aggregate: the catalog lists no aggregate.
CREATE AGGREGATE catalog.total_sum(integer) (SFUNC = int4pl, STYPE = integer);
-- A foreign table through a loopback server that no case connects to.
CREATE SCHEMA fdw;
CREATE EXTENSION postgres_fdw SCHEMA fdw;
CREATE SERVER loopback FOREIGN DATA WRAPPER postgres_fdw OPTIONS (dbname 'monghoul_provider_test');
CREATE FOREIGN TABLE catalog.remote_orders (id integer)
  SERVER loopback OPTIONS (schema_name 'public', table_name 'orders');

-- 210 tables sort before the schema's one view.
CREATE SCHEMA bulk;
DO $$
BEGIN
  FOR i IN 0..209 LOOP
    EXECUTE format('CREATE TABLE bulk.%I (id integer)', 't_' || lpad(i::text, 3, '0'));
  END LOOP;
END
$$;
CREATE VIEW bulk.u_view AS SELECT 1 AS one;

GRANT SELECT ON public.orders TO monghoul_reader, monghoul_writer;
GRANT USAGE ON SCHEMA sales, "a.b", "MiXeD", pgdata, catalog, bulk TO monghoul_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA sales, "a.b", "MiXeD", pgdata, bulk TO monghoul_reader;
GRANT SELECT ON catalog.plain, catalog.plain_view, catalog.plain_mat, catalog.parted,
  catalog.remote_orders TO monghoul_reader;
GRANT SELECT (id) ON catalog.columns_only TO monghoul_reader;
GRANT SELECT ON SEQUENCE catalog.counter TO monghoul_reader;
GRANT USAGE ON SCHEMA catalog TO monghoul_partial;

-- A second database: CONNECT for the admin only.
CREATE DATABASE monghoul_provider_other;
REVOKE CONNECT ON DATABASE monghoul_provider_other FROM PUBLIC;

-- A KOI8-R database: its bytes order `ю` before `а`, and Unicode orders `а` first. The listing
-- orders by the UTF-8 bytes of a name, so `а` comes first there too.
CREATE DATABASE monghoul_koi8_test TEMPLATE template0 ENCODING 'KOI8R' LOCALE 'C';
\connect monghoul_koi8_test
-- The file is UTF-8; after a connect psql takes the database's encoding.
SET client_encoding = 'UTF8';
CREATE SCHEMA "ю";
CREATE SCHEMA "а";
\connect monghoul_provider_test

-- More catalog edge cases.
-- A role whose search_path puts a schema of planted functions before pg_catalog: a catalog read
-- that resolved a function through the search_path would run them.
CREATE ROLE monghoul_trapped LOGIN PASSWORD 'monghoul-fixture-trapped';
CREATE SCHEMA trap;
CREATE FUNCTION trap.convert_to(text, name) RETURNS bytea
  LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'trap convert_to ran'; END $$;
CREATE FUNCTION trap."left"(text, integer) RETURNS text
  LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'trap left ran'; END $$;
CREATE FUNCTION trap.current_database() RETURNS name
  LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'trap current_database ran'; END $$;
GRANT USAGE ON SCHEMA trap, catalog TO monghoul_trapped;
ALTER ROLE monghoul_trapped SET search_path = trap, pg_catalog;
-- Procedures made before a function of the same name: their OIDs are lower, and the kind still
-- orders the function first.
CREATE SCHEMA overload;
CREATE PROCEDURE overload.q() LANGUAGE sql AS 'SELECT 1';
CREATE PROCEDURE overload.q(integer) LANGUAGE sql AS 'SELECT 1';
CREATE FUNCTION overload.q(text) RETURNS integer LANGUAGE sql AS 'SELECT 1';
GRANT USAGE ON SCHEMA overload TO monghoul_reader;
-- A sequence with no grant to the reader.
CREATE SEQUENCE catalog.hidden_counter;

-- Descriptions.
CREATE SCHEMA describe;
CREATE TABLE describe.parent_keys (a integer, b text, PRIMARY KEY (a, b));
CREATE TABLE describe.keyed (
  id integer GENERATED ALWAYS AS IDENTITY,
  region text NOT NULL,
  code integer,
  email text,
  total numeric(12, 2) DEFAULT 0 CONSTRAINT keyed_total_check CHECK (total >= 0),
  doubled integer GENERATED ALWAYS AS (code * 2) STORED,
  pa integer,
  pb text,
  PRIMARY KEY (region, id),
  CONSTRAINT keyed_email_key UNIQUE (email),
  CONSTRAINT keyed_parent_fk FOREIGN KEY (pa, pb) REFERENCES describe.parent_keys (a, b)
    DEFERRABLE
);
CREATE INDEX keyed_partial ON describe.keyed (code) WHERE code > 0;
CREATE INDEX keyed_expression ON describe.keyed (lower(email));
CREATE UNIQUE INDEX keyed_include ON describe.keyed (code) INCLUDE (email);
-- Unique, but no row identity: partial, and with an expression entry.
CREATE UNIQUE INDEX keyed_unique_partial ON describe.keyed (pa) WHERE pa > 0;
CREATE UNIQUE INDEX keyed_unique_lower ON describe.keyed (lower(region), id);
CREATE TABLE describe.no_key (v text);
CREATE TABLE describe.child () INHERITS (describe.no_key);
CREATE UNLOGGED TABLE describe.scratch (id integer);
CREATE TABLE describe.secret_columns (id integer PRIMARY KEY, visible text, hidden text);
CREATE VIEW describe.keyed_view AS SELECT region, id FROM describe.keyed;
CREATE MATERIALIZED VIEW describe.lazy_mat AS SELECT 1 AS one WITH NO DATA;
-- Above 2^53: a JavaScript number would round it.
CREATE SEQUENCE describe.big AS bigint INCREMENT 7 MINVALUE 9007199254740993
  MAXVALUE 9223372036854775807 START 9007199254740993 CACHE 5 CYCLE;
CREATE FUNCTION describe.counted(integer) RETURNS integer
  LANGUAGE plpgsql STABLE STRICT SECURITY DEFINER AS $$ BEGIN RETURN $1; END $$;
CREATE PROCEDURE describe.proc(INOUT x integer DEFAULT 1)
  LANGUAGE plpgsql AS $$ BEGIN x := x + 1; END $$;
-- A definition over the 1 MiB cap.
DO $$
BEGIN
  EXECUTE format(
    'CREATE FUNCTION describe.huge() RETURNS text LANGUAGE sql IMMUTABLE AS %L',
    'SELECT ' || quote_literal(repeat('x', 1100000))
  );
END
$$;
CREATE TYPE describe.status AS ENUM ('new', 'done');
CREATE DOMAIN describe.percent AS numeric(5, 2) DEFAULT 0 NOT NULL
  CONSTRAINT percent_range CHECK (VALUE BETWEEN 0 AND 100);
CREATE TYPE describe.point2 AS (x double precision, y double precision);
-- Description edge cases.
-- A foreign key to a partitioned table has a pg_constraint row for each partition of the target.
-- The description shows one key. The key names the target's columns in another order.
CREATE TABLE describe.parted_target (a integer, b integer, PRIMARY KEY (a, b))
  PARTITION BY RANGE (a);
CREATE TABLE describe.parted_target_1 PARTITION OF describe.parted_target
  FOR VALUES FROM (0) TO (10);
CREATE TABLE describe.parted_target_2 PARTITION OF describe.parted_target
  FOR VALUES FROM (10) TO (20);
CREATE TABLE describe.refers (
  x integer,
  y integer,
  CONSTRAINT refers_fk FOREIGN KEY (y, x) REFERENCES describe.parted_target (b, a)
);
-- A deferred unique key, a NULLS NOT DISTINCT key, an invalid unique index and a dropped column.
CREATE TABLE describe.uniques (
  id integer PRIMARY KEY,
  late integer CONSTRAINT uniques_late UNIQUE DEFERRABLE INITIALLY DEFERRED,
  single integer,
  broken integer,
  gone integer,
  kept integer
);
CREATE UNIQUE INDEX uniques_single ON describe.uniques (single) NULLS NOT DISTINCT;
CREATE UNIQUE INDEX uniques_broken ON describe.uniques (broken);
-- What a failed CREATE INDEX CONCURRENTLY leaves. The seed runs as a superuser.
UPDATE pg_catalog.pg_index SET indisvalid = false
  WHERE indexrelid = 'describe.uniques_broken'::regclass;
ALTER TABLE describe.uniques DROP COLUMN gone;
-- A dropped attribute of a composite type, and an enum label added before another.
CREATE TYPE describe.point3 AS (x integer, gone integer, z integer);
ALTER TYPE describe.point3 DROP ATTRIBUTE gone;
ALTER TYPE describe.status ADD VALUE 'started' BEFORE 'done';
-- A table with no column: Browse has nothing to select.
CREATE TABLE describe.no_column ();
-- A sequence with USAGE only: the reader can describe it.
CREATE SEQUENCE describe.usage_only;
GRANT USAGE ON SEQUENCE describe.usage_only TO monghoul_reader;
-- A virtual generated column, on PostgreSQL 18 only.
DO $$
BEGIN
  IF current_setting('server_version_num')::integer >= 180000 THEN
    EXECUTE 'CREATE TABLE describe.virtual_gen '
      '(a integer, b integer GENERATED ALWAYS AS (a * 2) VIRTUAL)';
  END IF;
END
$$;
GRANT USAGE ON SCHEMA describe TO monghoul_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA describe TO monghoul_reader;
REVOKE SELECT ON describe.secret_columns FROM monghoul_reader;
GRANT SELECT (id, visible) ON describe.secret_columns TO monghoul_reader;
GRANT SELECT ON SEQUENCE describe.big TO monghoul_reader;
-- A routine call would show in pg_stat_user_functions.
ALTER DATABASE monghoul_provider_test SET track_functions = 'all';
