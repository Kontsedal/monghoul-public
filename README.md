<h1 align="center">Monghoul</h1>

<p align="center">
  <b>Completion that knows your data. Plans that name the problem. A guard on production writes.</b>
</p>

<p align="center">
  A desktop client for MongoDB®, PostgreSQL®, ClickHouse®, SQLite, and Redis® or Valkey™.<br />
  Free and open source, for Windows, macOS and Linux. No account.
</p>

<p align="center">
  <a href="#install"><b>Install</b></a> ·
  <a href="#why-monghoul">Why Monghoul</a> ·
  <a href="#your-data">Your data</a> ·
  <a href="https://monghoul.com/docs/">Manual</a> ·
  <a href="#for-developers">For developers</a>
</p>

<p align="center">
  <img src="assets/hero.webp" width="900"
       alt="Two panels: a MongoDB find query with schema-aware autocomplete open on a nested shipping field and the matching orders in a tree below, and a PostgreSQL query with its result drawn as a bar chart. On the left, the connection tree with MongoDB, PostgreSQL, ClickHouse, SQLite and Redis connections" />
</p>

<p align="center">
  <a href="https://github.com/Kontsedal/monghoul-public/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/Kontsedal/monghoul-public?label=release" /></a>
  <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-blue" /></a>
  <a href="https://github.com/Kontsedal/monghoul-public/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/Kontsedal/monghoul-public/actions/workflows/ci.yml/badge.svg?branch=main" /></a>
  <a href=".wiki/guides/testing-coverage.md"><img alt="Line coverage" src="https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FKontsedal%2Fmonghoul-public%2Fbadges%2Fcoverage.json" /></a>
</p>

## Why Monghoul

### Completion that follows the pipeline

Monghoul samples your collections and completes field names, types and known values. In an
aggregation it also tracks what each stage adds, renames or drops. Below, `$group` is offered the
`customer` fields that only the `$lookup` two stages earlier created.

<p align="center">
  <img src="assets/pipeline.webp" width="820"
       alt="The aggregation builder with $match, $lookup, $unwind and $group stages. In the $group stage, typing $customer. opens a list of the joined customer fields: _id, country, email, lifetimeValue, tier and more" />
</p>

A MongoDB query is JavaScript, so a script can use variables, loops and `await` across collections.
On the SQL engines, completion comes from your schemas, tables and columns.

### A plan that says what is wrong

Explain puts the problem in one sentence. For a MongoDB collection scan it also proposes an
index to check on your data. On PostgreSQL it shows rows, times and buffers, and on ClickHouse the
granules a read selects.

<p align="center">
  <img src="assets/explain.webp" width="820"
       alt="Explain of a MongoDB find: 1 problem, COLLSCAN examined 1,842,006 documents of shop.orders and returned 40. The panel beside it offers a createIndex command on the status field, with a Create index button" />
</p>

### Safer on production, for you and for an AI assistant

Turn on write protection for a connection, and a write stops until you confirm it. On MongoDB the
check runs at the database driver, so `db.orders['deleteMany']({})` does not slip past it.

An AI assistant can work through the built-in MCP server, which is off until you start it. By
default its queries wait for your approval, and you choose the connections it can reach.

<p align="center">
  <img src="assets/approval.webp" width="440"
       alt="An approval card: an assistant's deleteMany on shop.orders waits for a decision. It says that Production is write-protected, with an unticked Override write protection box and a Don't allow button. The card says that nothing runs if you ignore it" />
</p>

### Five engines in one window

One sidebar, one editor and one set of result views. Review your grid edits on PostgreSQL and
apply them in one transaction. Browse Redis keys by prefix with `SCAN`, which does not block the
server.

<table>
  <tr>
    <td width="50%"><img src="assets/postgresql.webp" alt="A PostgreSQL draft: a SELECT in the editor and its rows in the result grid, with Previous rows, Next rows and Count rows above the grid" /></td>
    <td width="50%"><img src="assets/redis.webp" alt="The Redis key browser in Grouped mode: keys under their prefixes with loaded counts, and beside the list the fields of the hash session:42" /></td>
  </tr>
  <tr>
    <td align="center">PostgreSQL: a draft and its result</td>
    <td align="center">Redis: keys grouped by prefix</td>
  </tr>
</table>

MongoDB came first and has the most features. The other four engines arrived in version 2.0.

**Also in the app:** charts, a map of the relationships in a database, schema analysis, import and
export in JSON, CSV and Excel, a cluster monitor, and user and role management.
[`FEATURES.md`](FEATURES.md) describes every feature.

## Install

| Platform | How |
|---|---|
| Windows 10 or 11, x64 | `winget install Monghoul.Monghoul`, the [Microsoft Store](https://apps.microsoft.com/detail/9nls7c6vsg5s), or the `.exe` or `.msi` from [Releases](https://github.com/Kontsedal/monghoul-public/releases/latest) |
| macOS, Apple silicon or Intel | The `.dmg` for your chip from [Releases](https://github.com/Kontsedal/monghoul-public/releases/latest), or the [Mac App Store](https://apps.apple.com/app/monghoul/id6832919852) |
| Linux, x64 | The `.AppImage`, `.deb` or `.rpm` from [Releases](https://github.com/Kontsedal/monghoul-public/releases/latest) |

On Linux, install a package with `sudo apt install ./Monghoul_<version>_amd64.deb` or
`sudo dnf install ./Monghoul-<version>-1.x86_64.rpm`. To run the AppImage, make it executable with
`chmod +x` first.

- **Updates.** The app checks Releases for a new version and offers to install it. A store install
  gets its updates from the store.
- **Windows warning.** The Windows installers are not code-signed yet, so SmartScreen asks you to
  confirm the first run. The Microsoft Store build and winget avoid the warning.
- **macOS.** The `.dmg` builds are signed with a Developer ID and notarized by Apple.
- **Verify a download.** From 3.0.0, each release has a `SHA256SUMS` file, SBOMs and a build
  attestation for every file. [`SECURITY.md`](SECURITY.md#check-a-download) shows the commands.

## Your data

- **Saved passwords are encrypted** with a key in your system's credential store: the Keychain,
  Windows Credential Manager or the Secret Service. With no such store, Monghoul asks whether to
  keep a password for the session only or to store it with reduced protection.
- **Write protection stops a write you did not mean.** Turn it on for a connection, and Monghoul
  checks each call at the database driver, not only the text of the query. It is a guard rail and
  not a permission system: a run you confirm is sent.
- **An AI assistant reaches only the connections you allow.** The MCP server is off until you start
  it. By default, each query that an assistant sends with `query_execute` waits for your approval,
  and its read tools, such as a schema sample, do not. If you set "Reaching your databases" to
  "Allow", its MongoDB queries are JavaScript that runs with no review.
- **Usage data is off until you turn it on.** "Anonymous usage analytics" in Settings, or on the
  first screen, sends usage events to Mixpanel. They hold no query text, no database, table or
  collection names, no data and no credentials. An update from a version before 3.0.0 keeps your
  setting, which was on by default. A build from source sends nothing. The
  [privacy policy](legal/PRIVACY_POLICY.md) lists what is sent.

The [security model](docs/security-model.md) says what the app protects, from whom, and what it
does not.

## Get help

- **How to use the app**: [the manual](https://monghoul.com/docs/).
- **A question or an idea**: [Discussions](https://github.com/Kontsedal/monghoul-public/discussions).
- **A bug or a feature request**: [Issues](https://github.com/Kontsedal/monghoul-public/issues/new/choose).
  Remove passwords and private data from logs and screenshots first.
- **A vulnerability**: report it privately, as [`SECURITY.md`](SECURITY.md) describes.

## For developers

Monghoul is a [Tauri](https://tauri.app) app: a Rust shell, a React window, and a
[Bun](https://bun.sh) process, the sidecar, that talks to the databases. It uses the webview your
system already has and bundles no browser, so the Windows `.exe` installer of 2.3.0 is 45.7 MB. The
download is small, but the memory use is not: the system webview is a browser engine too.

```mermaid
flowchart LR
  subgraph app[Monghoul on your computer]
    window["Window<br/>React, src/renderer"]
    shell["Shell<br/>Rust and Tauri, src-tauri"]
    sidecar["Sidecar<br/>Bun, src/sidecar"]
    store[("Local store<br/>SQLite")]
  end
  ai["AI assistant<br/>off until you turn it on"]
  db[("Your databases")]
  shell -->|opens| window
  shell -->|starts| sidecar
  window <-->|tRPC on 127.0.0.1| sidecar
  sidecar --> store
  sidecar -->|"database drivers"| db
  ai -.->|MCP on 127.0.0.1| sidecar
```

The window never opens a database connection. Every query, edit and assistant call goes through the
sidecar.

### Build from source

You need [Bun](https://bun.sh) 1.5.0, [Rust](https://rustup.rs) through rustup,
[Node.js](https://nodejs.org) LTS, and the
[Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your system. Then:

```bash
git clone https://github.com/Kontsedal/monghoul-public.git
cd monghoul-public
bun install --frozen-lockfile
bun run dev             # starts the app; the first run also compiles the sidecar
```

[`docs/building-from-source.md`](docs/building-from-source.md) has the steps for each platform, the
build of an app to install, and what a build of your own has and has not.

### Project layout

```text
src-tauri/          Rust shell (Tauri v2): windows, native dialogs, updater; starts the sidecar
src/sidecar/        Bun sidecar: tRPC over local HTTP, database drivers, the SQLite store, MCP
src/renderer/       React UI: one folder per feature in features/, beside platform/, data/,
                    workspace/ and results/
src/shared/         Types and helpers the sidecar and the renderer share
tests/              integration/, clientIntegration/, rules/, helpers/, fixtures/; the unit and
                    client tests sit beside their code in __tests__ folders
scripts/            Release, check, fixture, Storybook and video scripts; see scripts/README.md
docker/             The compose files and the test and demo fixtures
.wiki/              How the code works and why: start at .wiki/index.md
release-logs/       The notes of each version
```

### Where to go next

| You want to | Read |
|---|---|
| Check that your set-up works, with no Docker | [`docs/first-run.md`](docs/first-run.md) |
| Send a pull request | [`CONTRIBUTING.md`](CONTRIBUTING.md) |
| Know how the code works | [`.wiki/index.md`](.wiki/index.md) |
| Know why it is built this way | [`docs/engineering-decisions.md`](docs/engineering-decisions.md) |
| Work here with a coding agent | [`AGENTS.md`](AGENTS.md), and [`docs/working-with-ai.md`](docs/working-with-ai.md) for the method |
| Make a release | [`RELEASING.md`](RELEASING.md) |

## Licence

Monghoul is licensed under the [Apache License 2.0](LICENSE). [`NOTICE`](NOTICE) and
[`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) list the software it includes. The Monghoul
name and logo are trademarks, covered by [`TRADEMARKS.md`](TRADEMARKS.md).

Redis is a registered trademark of Redis Ltd. Any rights therein are reserved to Redis Ltd.
ClickHouse is a registered trademark of ClickHouse, Inc. https://clickhouse.com/ Postgres,
PostgreSQL and the Slonik Logo are trademarks or registered trademarks of the PostgreSQL Community
Association of Canada, and used with their permission. Valkey is a trademark of LF Projects, LLC.
Monghoul is an independent project, and these owners do not endorse, support or certify it.
