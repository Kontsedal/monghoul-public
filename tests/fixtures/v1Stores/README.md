# v1 store fixtures

These files are the stores that v1 releases write, as SQL text. They are the inputs for the v2
upgrade, and the seeded ones hold the saved data the upgrade stages touch.
`src/sidecar/platform/storage/__tests__/v1StoreFixtures.unit.test.ts` opens each one the way 1.14.1 opens a store and checks the
outcome. It launches through `tests/helpers/v1Launch.ts`, a frozen copy of the 1.14.1 launch code
from tag v1.14.1, because the app no longer holds that code.

The test loads a file with `Database.exec` inside one transaction, with foreign keys off. Never
write to the committed files: copy them into a temporary or in-memory database first.

## Provenance

`scripts/v1-store-fixtures.ts` made every file in this folder, with `scripts/lib/v1StoreChild.ts`,
`scripts/lib/v1StoreSeedData.ts` (the synthetic values) and `scripts/lib/sqliteSqlDump.ts`. For each
store it exports the release's `src/main` and `src/shared` from its git tag, and it runs that
release's own storage code in a separate process. Only the npm packages come from the checkout that
ran the script, so a file shows what the release's code writes, not a byte copy of a user's store.

`manifest.json` records the date, the checkout revision, the SHA-256 of the generator files
(`generatorSha256`), and for each fixture its tag, kind, secret format and SHA-256. A format entry
lists the member tags of its format. A seeded entry lists the seed steps that ran (`seeded`) and
the features its release does not have yet, with the tag that brought each one (`absent`).
`formatsFrom` names the run that wrote the format fixtures, which is an earlier run when the last
one used `--seeded-only`. Each run record names the commit that held the generator, the generator
files and their hash, and the generator stops when a generator file has uncommitted edits. The
test fails when a file no longer matches its hash, and when the formats no longer cover
52 tags in 18 groups.

## What is here

- `formats/<tag>.sql`: the store a release creates on its first launch, with no user data. The
  generator builds the fresh store of every tag from v1.4.0 to v1.14.1 (52 tags), groups the tags
  by their exact CREATE statements, and keeps the first tag of each group (18 groups). The
  manifest lists each group's members.
- `seeded/<name>.sql`: a store with synthetic user data, written through the release's own
  repositories. There is one file per secret format of the connection fields:

| File | Release | Connection secrets |
|---|---|---|
| `v1.4.19-plaintext.sql` | 1.4.19 | Plaintext. Field encryption arrived in 1.4.20. |
| `v1.11.0-legacy.sql` | 1.11.0 | AES-GCM envelope keyed from the device ID, no AAD. The URI still holds its password. |
| `v1.14.1-legacy.sql` | 1.14.1 | The same envelope, written in the `legacy` state (no root key); the sweep took the password out of the URI. |
| `v1.14.1-keychain.sql` | 1.14.1 | The root-key envelope (`$ENC$v2.`, AAD per field and row), stamped in `ui_state.secret_key_id`. |

The license key, the license email and the MCP token stayed plaintext until 1.12.0. The 1.4.19 and
1.11.0 stores hold them as plain text. The 1.14.1 stores hold them in the envelope of the state
the store was written in, as they hold the connection secrets.

Releases before 1.4.0 wrote `monghoul-v5.db` or `monghoul-v6.db`. 1.4.0 started a new
`monghoul.db` and left those files behind, so no v1.14.1 store comes from them, and none is here.

## The synthetic data

Every value is invented, and nothing comes from a real store. Each seeded store holds what its
release can write:

- connections:
  - `fixture-conn-scram`: a username and password, an SSH password, and a URI password that
    differs from the saved one on purpose;
  - `fixture-conn-aws`: an AWS access key, secret key and session token;
  - `fixture-conn-x509`: a certificate path, a passphrase and a CA path;
  - `fixture-conn-kerberos`: a principal, a service name and a credential cache path. v1 stores
    no Kerberos secret, because the ticket comes from the system;
  - `fixture-conn-ldap`: an LDAP username and a password;
  - `fixture-conn-atlas`: a password and an Atlas API key pair, with the private key sealed;
  - `fixture-conn-atlas-sa`: an Atlas service account, with the client secret sealed;
- the catalog cache of `fixture-conn-scram`: the database `shop`, the collections `orders` and
  `customers` (with a validator), two indexes, size stats, and the analyzed schema of `orders` in
  `collections.schema`, in the shape of its release;
- the schema curation of `shop.orders`, and a Database Map relationship and finished scan of
  `shop`;
- two favorites and a pinned collection. The query favorite has result view settings (view type,
  pinned columns, read preference, chart, table and tree configs, page size). The release's `add`
  writes each JSON setting as a JSON string inside the JSON column, so the file holds them encoded
  twice, as a real store does. The other favorite is a markdown note;
- two panels in a split layout, each with an active tab, and a tab of every kind the release has:
  query, markdown, JSON viewer, cluster monitor, user management and Database Map. One query tab
  has a `tab_results` row and a link to the query favorite, and the markdown tab links to the note.
  One query tab is closed, one is in a detached window, and one has no panel;
- a query history row;
- sidebar folders with nodes: a favorites folder with a subfolder and both favorites, a
  connections folder with `fixture-conn-scram`, and the pinned collection;
- two snippets, one of them the default query, and a custom theme set as the active theme;
- the `kv` keys `lastSeenVersion` and, from 1.14.0, the hidden Database Map findings of `shop`;
- in `ui_state`: a sidebar width of 321, the device ID, expanded tree items, keybinding overrides
  and feature visibility;
- MCP settings: enabled, a token, a port, a scope, a tool policy, blocked categories and tools,
  and `skip_query_tabs`, and one `mcp_activity` row;
- a Pro license row with a key, an email, and a signature by the release's own `signLicense`.

A feature that arrived after a release is not in its store. The manifest lists it under `absent`
for that store, and `SINCE` in `scripts/lib/v1StoreSeedData.ts` names the first tag of each:

| Feature | First tag | Not in |
|---|---|---|
| Keybinding overrides | v1.6.0 | 1.4.19 |
| Feature visibility | v1.7.0 | 1.4.19 |
| Atlas API key, user management tab, MCP scope | v1.8.2 | 1.4.19 |
| Atlas service account | v1.9.0 | 1.4.19 |
| MCP tool policy, blocked categories and tools, `mcp_activity` | v1.10.0 | 1.4.19 |
| MCP `skip_query_tabs` | v1.11.0 | 1.4.19 |
| Schema curation, Database Map rows, tab and hidden findings | v1.14.0 | 1.4.19, 1.11.0 |

v1 cannot write some records that v2 must read: a connection with an unknown provider, a tab of an
unknown kind, and a favorite whose connection row is gone. They are not here: they are
built as v2-format fixtures.

The keys:

- The device ID is `test-device-0000-1111-2222` (`TEST_DEVICE_ID` in `tests/helpers/secrets.ts`).
  It is stored in `ui_state.device_id`, as every v1 release stores it, and the release reads it
  back from there. A legacy envelope is therefore readable from the store file alone, and so is a
  backup of the file.
- The root key is 32 bytes of `1` (`testRootKey(1)`).

## Regenerating

Run `bun scripts/v1-store-fixtures.ts` from the repository root, with the v1 tags fetched. It takes
a few minutes, and a seed step that fails stops it. Every file changes on a re-run, because the
stores hold random IDs and timestamps and the seeded envelopes use random IVs. Regenerate only to
add a fixture or after a change to the generator.

After a change to the seed steps alone, run `bun scripts/v1-store-fixtures.ts --seeded-only`. It
rebuilds the four seeded stores and keeps every `formats/*.sql` file and its manifest entry as they
are. It stops when a format file no longer matches its manifest hash.

Commit the generator before a run, because the generator stops on uncommitted generator edits.
The script formats the manifest with Biome. Commit the fixtures with the manifest.
