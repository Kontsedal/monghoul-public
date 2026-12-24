-- The demo's logins besides the admin. The reader has readonly = 1 in its settings: it
-- may send no setting and may not stop a query, so the demo shows those paths. The
-- writer reads both seed databases and changes demo.scratch, demo_scratch and demo_drop_me (or
-- demo_renamed) only (45-writes.sql). Its max_table_size_to_drop of 1 MB makes the server refuse
-- a Drop or a Clear All Rows of demo_scratch.big_log, and no other table of the seed is that large.

CREATE USER demo_reader IDENTIFIED WITH sha256_password BY 'monghoul-demo-reader'
  SETTINGS readonly = 1;
GRANT SELECT, SHOW, dictGet ON demo.* TO demo_reader;
GRANT SELECT, SHOW ON demo_archive.* TO demo_reader;

CREATE USER demo_writer IDENTIFIED WITH sha256_password BY 'monghoul-demo-writer'
  SETTINGS max_table_size_to_drop = 1000000;
GRANT SELECT, SHOW, dictGet ON demo.* TO demo_writer;
GRANT SELECT, SHOW ON demo_archive.* TO demo_writer;
GRANT INSERT, ALTER UPDATE, ALTER DELETE, TRUNCATE ON demo.scratch TO demo_writer;
-- The tree's actions, the Create drafts, the grid and the import.
GRANT SELECT, SHOW, INSERT, ALTER UPDATE, ALTER DELETE, ALTER ADD COLUMN, ALTER DROP COLUMN,
  ALTER MODIFY COLUMN, ALTER RENAME COLUMN, ALTER COMMENT COLUMN, CREATE TABLE, CREATE VIEW,
  DROP TABLE, DROP VIEW, TRUNCATE, DROP DATABASE ON demo_scratch.* TO demo_writer;
-- demo_drop_me may be dropped, made again with the Create Database draft, and renamed to
-- demo_renamed and back: a RENAME DATABASE needs CREATE DATABASE and INSERT on the new name.
GRANT SELECT, SHOW, INSERT, CREATE DATABASE, CREATE TABLE, CREATE VIEW, DROP TABLE, DROP VIEW,
  DROP DATABASE ON demo_drop_me.* TO demo_writer;
GRANT SELECT, SHOW, INSERT, CREATE DATABASE, CREATE TABLE, CREATE VIEW, DROP TABLE, DROP VIEW,
  DROP DATABASE ON demo_renamed.* TO demo_writer;
GRANT SELECT ON system.processes TO demo_writer;
GRANT KILL QUERY ON *.* TO demo_writer;
