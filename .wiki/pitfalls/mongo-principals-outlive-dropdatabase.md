---
title: Mongo users and roles survive dropDatabase, so a test suite that creates them must sweep them
type: pitfall
covers:
  - tests/clientIntegration/sweepPrincipals.ts @a3cc9e977b78
  - tests/clientIntegration/sweepPrincipals.client.integration.test.ts @3a9ea6e76195
  - tests/integration/routers/users.integration.test.ts @232ec8365a3f
edges:
  - {type: tested-by, target: ../../tests/clientIntegration/sweepPrincipals.client.integration.test.ts}
  - {type: related, target: atlas-user-management.md}
  - {type: documented-in, target: ../guides/client-architecture.md}
last_verified: 2026-12-22
confidence: high
---

# Mongo users and roles survive `dropDatabase`, so a suite that creates them must sweep them

A MongoDB "principal" is a user or a role. Read this page before you write a test that creates one.
Users and roles do not live in the database they are scoped to. They live in `admin.system.users`
and `admin.system.roles`, which `dropDatabase()` never touches. A run that dies before its own
cleanup therefore leaks principals for good.

They pile up with each such run. Past a few dozen, the answer of `usersInfo: {forAllDBs: true}` is
large enough to crash the Bun test runner.

## The rule

**A new client integration suite that creates Mongo principals names each one `<prefix>_<digits>`
and calls `sweepPrincipals(client, { dbs, prefixes })` from
`tests/clientIntegration/sweepPrincipals.ts`, before its first test and after its last.** The suite
owns its list of prefixes. The sweep on the way in is the half that cleans up after a run that was
killed. `userManagement`, `mcpAndUserModals` and `userManagementAuth` in the same folder do this.

Two constraints on the helper:

- **It matches `<prefix>_<digits>`, by prefix, not by database.** `mcpAndUserModals` puts users on
  `admin` and `$external` beside the container's own seeded accounts, so a bare `startsWith` would
  eat `atlas_temporary_123456`. `sweepPrincipals.client.integration.test.ts` checks this. Read it
  before you relax the pattern.
- **It assumes runs do not overlap.** A sweep on the way in deletes another run's live principals
  if two suites share a container concurrently.

The server-side equivalent is `dropAllTestPrincipals` in
`tests/integration/routers/users.integration.test.ts`. It drops every principal on its own test
database, so it needs no prefix.
