# Map: MongoDB

How a MongoDB connection opens and authenticates, how a query runs, and what the app does with the
result. Each line is one page and the question it answers. Back to [the router](../index.md).
The adapter's code is in `src/sidecar/providers/mongodb/`, and its `README.md` names each part.

## Connections and authentication

- [connections](../modules/connections.md): how is a MongoDB server saved, opened, discovered and administered?
- [connection-lifecycle](../flows/connection-lifecycle.md): what happens from Add to Test, Sync, Open and Close?
- [ConnectionService](../entities/ConnectionService.md): who reads a MongoDB profile and runs Test Connection?
- [MongoClientFactory](../entities/MongoClientFactory.md): who builds a one-shot MongoDB client?
- [mongo-utils](../modules/mongo-utils.md): which helpers build the URI, options and SSH tunnel?
- [two-paths-open-a-mongo-client](../pitfalls/two-paths-open-a-mongo-client.md): why does a URI change at the factory miss the pool?
- [connection-pool-two-signal-tiers](../pitfalls/connection-pool-two-signal-tiers.md): why does one caller's abort not kill a shared connect?
- [bun-dns-srv-lookups](../pitfalls/bun-dns-srv-lookups.md): why must `dnsSetup.ts` run first for SRV lookups to work?
- [auth-strategies](../modules/auth-strategies.md): which auth methods exist, and which strategy file runs each one?
- [auth-options-replace-the-uri-credential](../pitfalls/auth-options-replace-the-uri-credential.md): why does `options.auth` wipe the URI's password?
- [aws-credentials-go-through-a-provider](../decisions/aws-credentials-go-through-a-provider.md): how must AWS credentials reach driver 7?
- [an-options-object-is-not-a-contract](../pitfalls/an-options-object-is-not-a-contract.md): why did green unit tests hide a broken AWS login?
- [one-oidc-sign-in-per-profile](../decisions/one-oidc-sign-in-per-profile.md): how does MONGODB-OIDC sign in, and when may it open a browser?
- [atlas-two-credential-kinds](../decisions/atlas-two-credential-kinds.md): how are Atlas API keys and service accounts handled?
- [atlas-user-management](../pitfalls/atlas-user-management.md): why must Atlas credentials stay in the sidecar?
- [user-management](../modules/user-management.md): how does the users and roles tab work, on a server and on Atlas?

## Queries

- [query](../modules/query.md): what runs the user's JavaScript: the sandbox, the db proxy, the write guard, the `tab` router?
- [query-execution](../flows/query-execution.md): how does a query tab's code travel from Run to the stored result?
- [script-worker](../modules/script-worker.md): how does a script in its worker reach the driver, and what crosses the port?
- [mongodb-scripts-run-in-a-worker](../decisions/mongodb-scripts-run-in-a-worker.md): why does a MongoDB script run in a worker, and what does that cost?
- [an-export-script-has-no-time-limit](../decisions/an-export-script-has-no-time-limit.md): why has the script of a query export no time limit?
- [a-result-reaches-the-renderer-only-through-storage](../pitfalls/a-result-reaches-the-renderer-only-through-storage.md): where is a result stored before the grid shows it?
- [query-run-coordinator](../modules/query-run-coordinator.md): who runs and stops a run, and what is "Unknown outcome"?
- [query-run-coordinator-operations](../modules/query-run-coordinator-operations.md): what does a run keep: its operation ID, outcome, result?
- [MongoKernel](../entities/MongoKernel.md): what compiles and runs the user's JavaScript, and what does the db proxy see?
- [user-code-wrapping](../pitfalls/user-code-wrapping.md): what goes wrong when user code is wrapped in an async function?
- [a-cursor-a-script-leaves-open-stays-on-the-pooled-client](../pitfalls/a-cursor-a-script-leaves-open-stays-on-the-pooled-client.md): who closes a cursor?
- [write-protection](../modules/write-protection.md): how is a destructive operation found and confirmed on a protected connection?
- [explain-shape-realities](../pitfalls/explain-shape-realities.md): what does MongoDB's explain output look like on 7.0 and 8.0?

## The editor and the schema

- [editor-completion](../modules/editor-completion.md): what does completion offer in the query editor and the stage editor?
- [editor-types](../modules/editor-types.md): which TypeScript declarations does the query editor read?
- [a-declaration-and-its-runtime-drift-both-ways](../pitfalls/a-declaration-and-its-runtime-drift-both-ways.md): how does the `.d.ts` drift from the sandbox?
- [a-sentinel-a-real-key-can-equal](../pitfalls/a-sentinel-a-real-key-can-equal.md): why did the first editor get the wrong schema types?
- [schema-analysis](../flows/schema-analysis.md): how is a collection's schema sampled and inferred, and what survives the user's edits?
- [aggregation-builder-state](../flows/aggregation-builder-state.md): where are the three copies of a builder pipeline, and what keeps them equal?

## Results and edits

- [exact-result-types](../flows/exact-result-types.md): which types does a stored result lose, in edit, copy, export?
- [mongodb-staged-edits](../modules/mongodb-staged-edits.md): how do staged edits of a MongoDB result work: the draft, Review, Apply?
