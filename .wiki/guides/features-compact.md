---
title: Features, the short version
type: guide
covers:
  - src/renderer/
edges:
  - {type: documented-in, target: ../../FEATURES.md}
last_verified: 2026-12-22
confidence: high
---
# Monghoul features, the short version

A one-page summary of what Monghoul does, for a reader who will not open the full list.
[`FEATURES.md`](../../FEATURES.md) is the authority. Each claim here comes from it, and the
section is named beside the claim.

Monghoul is a desktop client for MongoDB, PostgreSQL, ClickHouse, SQLite, and Redis with Valkey.
It is free and open source under the Apache-2.0 licence, with no account and no in-app purchase
(§20).

The sections below describe MongoDB. PostgreSQL and ClickHouse are in §21, SQLite in §22 and Redis
in §23, each with its own file under `docs/features/`.

## Connect

- Authentication from none and a username and password to X.509, LDAP, Kerberos, AWS IAM and OIDC
  sign-in in the browser (§1.2).
- SSH tunnels with a password or a private key. The tunnel checks the server's host key before it
  sends either (§1.2).
- A new connection is tested before it is saved, and a Test can be stopped while the server is
  slow to answer (§1.1).
- Saved passwords are encrypted with a key that the system's credential store holds (§1.2).
- **Write protection** on a connection, or on some of its databases and collections, asks for a
  confirm before a write. The sidecar enforces it at the driver, not by reading the query text
  (§1.4).

## Find your way

- A sidebar tree of connections, databases, collections, indexes and validation rules, with search
  and folders (§2.1, §2.4).
- Hover previews of counts, sizes and protection (§2.1). Pinned collections and favorite queries
  (§2.3).
- A command palette on Ctrl or Cmd+K (§2.5).

## Write queries

- A Monaco editor that completes MongoDB collection names, field names and values from your data,
  and follows fields through `$lookup`, `$group` and `$project` (§3.2).
- The query environment includes Faker, Luxon, Day.js, Lodash and Zod (§3.3).
- A visual aggregation builder with stage previews (§4).

## Read results

- Tree, Table, JSON, Result, Explain and Chart views, offered by the shape of the result (§5.1).
- Edits in place, with the same confirm on a protected target (§5.6).
- Charts: bar, horizontal bar, line, area, pie, scatter, single number, histogram, heatmap and box
  plot (§6.3).
- Export as JSON, CSV, TSV or Excel (§5.8).

## Move and shape data

- Import from JSON, CSV and Excel, by insert, upsert or drop then insert (§8.1).
- Export a collection or a whole database, or copy it to another connection (§8.2).
- Generate up to 100,000 test documents from a field builder (§9.3).
- Schema analysis that reads at most 10,000 documents, and index and validation management (§9).

## Watch and administer

- A cluster monitor with live metrics, running operations and the profiler (§12).
- Users and roles (§11). Database and collection administration (§10).
- Operation logs of every query, import, export and change, kept for 100 to 5,000 entries or
  without a limit (§14).

## Work in tabs and panels

- Query, Markdown and monitor tabs, split panels, and tabs detached into their own windows (§7).
- Built-in themes and a theme editor (§13).

## AI access

- A local MCP server lets an AI assistant read and work in Monghoul (§16).
- The user picks the connections it reaches, and sets each kind of action to "Ask first" or
  "Allow". A destructive query on a protected target waits for the user's approval each time
  (§1.4, §16).

## Size

The Windows installer of 2.3.0 is 45.7 MB, because the app uses the webview the system already
has ([README](../../README.md#for-developers)).
