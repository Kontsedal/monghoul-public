# Monghoul Feature Specification

*Last updated: 2026-12-20*

## Purpose

This document defines Monghoul's user-visible product behavior. It is the feature contract for the desktop client, not an implementation guide.

Monghoul connects to MongoDB, PostgreSQL, ClickHouse, SQLite, and Redis with Valkey. Sections 1 to 19 describe MongoDB and the parts of the app that every engine shares. Section 20 says how the app is licensed and distributed. Sections 21 to 23 describe the other engines, and each has its own file in `docs/features/`: PostgreSQL and ClickHouse (21), SQLite (22), and Redis and Valkey (23).

A requirement applies to every build on every platform, unless it names a platform, a store build or an engine. Internal architecture, libraries, storage choices, component names, and performance techniques are out of scope.

A reference such as §5.6 names a numbered section of this file or of a file in `docs/features/`. A unit test, `tests/rules/repo/featuresReferences.unit.test.ts`, checks that each one names a heading that exists.

---

## 1. Connections

### 1.1 Connection profiles

- Users can create, edit, test, connect, disconnect, and delete saved MongoDB connections.
- **Delete asks first and says what goes.** The confirmation counts the connection's pinned collections and running operations, and lists the monitor, user-management and Database Map tabs that close. It says that the connection's schema curation and Database Map data go, and that its query tabs and the query history stay.
  - When the connection has query favorites, the confirmation asks what happens to them: keep them with no connection, or move them to another connection. A favorite kept with no connection shows as "No connection (was Prod)" in the sidebar and the command palette, and the sidebar search finds it by that name.
  - A query tab whose connection was deleted stays open with its code and last result. It says "Connection unavailable" and offers Select connection and Copy query, and Run is off until you pick a connection.
  - The delete removes the connection's pinned collections and keeps its operation-log history. It closes the open connection and forgets any password held for the session. Every running export, import, collection copy, Database Map scan or query of the connection stops first, and so does a copy into it from another connection. A database duplicate or clone stops after the collection it is copying. Every open window refreshes.
- A connection can be configured from a MongoDB URI or from individual fields.
- Pasting or switching from a URI populates the corresponding host, port, credentials, authentication, TLS, replica-set, and read-preference fields.
- Pasting text that is not a MongoDB connection string reports that it could not be read rather than leaving the fields silently unchanged.
- Individual fields describe a single host. Converting a URI that names several hosts keeps the first and reports which ones were dropped, pointing back at connection-string mode to keep the whole seed list.
- URI parameters the individual fields do not model — `retryWrites`, `w`, `appName`, and the like — survive a round trip through individual fields and back.
- Both mongodb:// and mongodb+srv:// URIs are supported. In individual-fields mode an SRV option replaces host and port with a single DNS seed hostname.
- MongoDB server 4.4 or newer is required. Connecting to an older server fails with an error rather than opening.
- A connection profile includes:
  - Host, port (27017 by default), and optional default database.
  - A user-defined name of up to 100 characters, and a color: one of twelve presets, a custom hex value, or none.
  - A generated, deduplicated name when no name is supplied. It is built from the host, the port when it is not the default, and the default database, with a numeric suffix when that name is taken. The generated name is written back into the field, so users see what was saved.
  - Connection timeout, set in seconds between 1 and 3600 and defaulting to 30. It bounds establishing the connection, the connection test, and query execution alike. An unreadable value falls back to the minimum.
  - Default result cap, 1,000 documents unless changed.
  - Direct or replica-set topology.
  - Replica-set name and read preference. Both are stored only while the topology is replica set.
  - Automatic explain-statistics preference, on by default.
  - Automatic query execution when a tab is first opened in a session ("Auto-run on open"), on by default.
  - Per-connection overrides for automatic schema analysis and for the schema sample size — 50, 100, or 500 documents — each defaulting to the global setting.
  - Whether query results are saved, on by default. When off, result documents stay out of the local database and out of the operation log. The rows still show while the app is open. After a restart the tab comes back with its code, its timings, and its saved chart, and the user runs the query again to see rows.
  - Visibility filters and write-protection scope.
  - "Stage edits and write them on Apply", off by default, under Write Protection on the Advanced tab. With it on, the inline edits and deletes of a result wait in a draft until Apply (§5.6).
- The editor is organized as General, Security, and Advanced tabs plus a collapsible Display and Filtering section. Security and Advanced mark themselves when they hold non-default settings, and a validation failure returns to General with the rejected field itself marked, not only described.
- Connection colors identify related sidebar items and tabs.
- Creating a connection tests its connectivity and credentials before saving, and a failed test cancels the save. An existing connection can be tested on demand; saving an edit does not re-test.
- A test always sends the password on screen, including for a connection configured not to store one.
- A test can be cancelled. Cancelling stops the attempt on the server side, not only in the dialog, and the same attempt can be cancelled from the current-operations list. The dialog cannot be dismissed while a test or save is in flight.
- Connection names must be unique; saving a duplicate name is rejected, and the reason is shown on the name field as well as announced.
- Switching from individual fields to a connection string warns when the selected authentication cannot be expressed in a URI, and keeps those credentials if the switch is declined.
- Saving a change to a connection's address, login, SSH, TLS or timeout closes its open connection and its Cluster Monitor connection, so the next query uses the new settings. It also cancels the connection's running queries, exports, imports, copies, schema analyses, size reads and Database Map scans, which are listed as "Cancelled because the connection settings changed", and a query that started just before the change is stopped with "The connection settings changed while this was starting. Run it again." rather than run with the old settings. A change to the name, the color, the filters, the result cap or the run options keeps them open and cancels nothing, so a running query goes on. A change of only the name or the color saves at once. Turning write protection on, or making it cover more, keeps the connection open but stops its running queries, scripts, explains, previews and generated writes, including one that was just starting, which are listed as "Cancelled because write protection changed". A write already sent to the server still completes. Exports (an export of all matching results included), imports and copies go on. Turning it off or narrowing it stops nothing. A disconnect cancels the connection's running work, and a connection that is still opening, as the user's own cancel.
- If another window changed the connection since the editor opened, Save shows a message with Reload instead of saving. Reload reads the connection again and keeps the fields you changed; an address or login you changed, or a password you typed, stays as you left it. If the connection was deleted meanwhile, the editor says so and Save is off.
- Opening a connection is itself a cancellable operation: it appears in the current-operations list while it runs, and cancelling it is reported as a cancellation rather than as a connection failure. Switching to a query tab opens its connection in the background (§3.4).

### 1.2 Authentication and transport

- Supported authentication modes are:
  - None.
  - Username and password.
  - SCRAM-SHA-1.
  - SCRAM-SHA-256.
  - X.509.
  - LDAP.
  - Kerberos.
  - AWS IAM.
  - OIDC.
- Authentication source is configurable. Read off a pasted URI it follows the driver's own rule: the `authSource` parameter, else the database named in the URI path, else `admin`.
- Username and password lets the server negotiate the mechanism; the two SCRAM modes request their mechanism explicitly.
- X.509 takes a client certificate file and an optional passphrase.
- LDAP takes an LDAP username and a password.
- Kerberos takes a principal, a service name defaulting to `mongodb`, and an optional credential-cache file.
- Kerberos host canonicalization is its own control, offered as Off, Forward, and Forward and reverse. It is unrelated to the credential cache, which is read by the `kerberos` module from `KRB5CCNAME` and never reaches the driver.
  - The control also offers a "no setting" value, which a Kerberos connection saved before the control existed carries. It keeps the older rule: a filled-in credential-cache path turns canonicalization on. Such a connection goes on connecting exactly as it did.
- AWS IAM takes an access key ID, a secret access key, and an optional session token for temporary credentials. Leaving both key fields empty uses the AWS credentials already on the machine instead: an instance role, a single sign-on session, a web identity token, or a configured AWS profile. One field on its own is refused, and the message says to clear both to use the machine's credentials.
- An AWS IAM connection string can be pasted as it comes from Atlas, with the access key in place of the username. Switching such a string to individual fields moves the key and the secret into the AWS fields rather than the username and password fields, and a session token written into the string is moved with them.
- OIDC is MONGODB-OIDC with the browser sign-in. Monghoul opens the identity provider's page in the browser when it connects, and it stores no password. The method takes an optional username, which the server can use to pick the identity provider and which the provider gets as a hint.
  - Redirect URI must be a loopback http address with a port, and it must match the address registered at the identity provider. An empty field means `http://localhost:27097/redirect`.
  - "Trust this server with my sign-in" is off by default. Without it, Monghoul sends the sign-in only to MongoDB Atlas and to this computer. The dialog says so under the checkbox when the server is another host.
  - "Stay signed in" is on by default. It keeps the sign-in between app starts, encrypted like a saved password. When it is off, each app start asks for a new sign-in. A change of the server or of the username removes the kept sign-in.
  - A connection string with `authMechanism=MONGODB-OIDC` works too, and Connection String mode shows the same three settings under the string. A string that asks for a machine sign-in (`ENVIRONMENT`) is refused with a message that names the property.
  - While the browser is open, the app shows that it waits and names the provider's host. Test Connection shows it in the dialog's footer, and every other connect shows a toast that stays. Both offer Open the page again and Cancel. The wait ends after 5 minutes.
  - Only an action of the person opens the browser: Connect, Test Connection, a run in a tab. Background reads, an AI client's call and an export job do not open it. When they find no sign-in, the tree and the Cluster Monitor show "Not signed in" with a Sign in button.
  - Monghoul opens only an https page, or an http page on this computer.
  - The menu of an OIDC connection has Sign Out. It forgets the sign-in and disconnects, so the next connect opens the browser again.
  - An export, an import, a copy or a data generation job uses the sign-in it starts with. A job that runs longer than its sign-in ends with "The sign-in expired during the job. Run the job again."
- Certificate, key, and credential-cache files can be typed or chosen through a file browser; cancelling the browser leaves the field unchanged.
- Each mode checks its required fields before dialling and names the missing one. An X.509 certificate file that cannot be read is reported as missing rather than attempted.
- Authentication mode, credentials, and authentication source are configured in individual-fields mode; a connection defined by a URI is entered with its credentials in the URI.
- **A saved connection string does not keep the user's password in it.** Whichever way the connection was defined, the `user:password@host` credential is taken out of the string before it is stored and kept only in the encrypted field beside it. It is put back when a connection is opened, so nothing about using the connection changes. A password supplied instead through a connection-string option, `proxyPassword` or `tlsCertificateKeyFilePassword`, is taken out and kept the same way; it is written back only while the URI still names the option it belongs to, so removing the proxy from the string removes its password with it. An `AWS_SESSION_TOKEN` written into `authMechanismProperties` is the third such secret and follows the same rule, against `authMechanism` as the option it belongs to.
- Stored secrets — passwords, certificate passphrases, AWS secrets, and SSH passwords — are encrypted on the device that saved them, with a key held by the operating system's credential store: the Keychain on macOS, Credential Manager on Windows, and the Secret Service on Linux. The key is not kept in the app's own database, so a copy of that file is not enough to read the passwords in it.
- On Linux, `MONGHOUL_KEYRING` names which credential-store collection holds the key, for a session whose default collection is missing or locked. The app waits up to 30 seconds for the store, so an unanswered keyring unlock prompt delays startup rather than preventing it.
- Where no system credential store is available, the first save of a database password asks whether to keep it for this session, the default, or to store it with reduced protection, encrypted with a key derived from the app's own data. Settings › Security changes the choice; switching to the session asks before deleting stored passwords and says how many. SSH passwords, other connection secrets and the AI access token are stored either way. An install that already stored passwords keeps doing so.
- With reduced protection the app still encrypts the same fields but has to derive the key from its own data, which is weaker. The connection string still gives up its password there, because taking the credential out of the URI needs no key at all. Only the choice of key changes. The settings panel says which of the two is in use. It says "Credentials are stored with reduced protection" both without a system key and when an upgrade step that moves saved passwords under the system key did not finish; a restart tries that step again. It reports separately when some stored credentials cannot be read, when they were encrypted with a different key, and when no key reached the app at all.
- A secret that cannot be decrypted, such as one from a profile copied between machines, is treated as empty; it does not hide the other connections or block editing or deleting the affected one. It is also left untouched rather than overwritten, so editing the connection for any other reason does not destroy it.
- A stored password does not follow a connection string to another server. Editing the string so it names a different scheme, user or host drops the stored password rather than sending it to the new host, at connect and at Test alike. The same holds for an SSH password when the tunnel moves to another host, port or user, for the AWS secret key and session token when the server changes, and for any of these when the SSH tunnel is turned on or off or moves to another jump host, because the same address then reaches another server.
- **The connection editor never shows a saved secret.** Each secret box (password, SSH password, certificate passphrase, AWS secret key, AWS session token) opens empty and says whether the secret is saved, held for this session, or unreadable. An empty box keeps the secret. Typing replaces it. A Clear button removes it, and Undo takes the Clear back before you save. In Connection String mode a password typed into the string is taken out of the string and saved as the new password.
- **Save password** can be turned off for password-based authentication (username/password and SCRAM), the two modes that have a password to withhold. It is also offered in Connection String mode whenever there is a password to withhold — one typed into the string, or one a previous save stored beside it.
  - When off, the password is not written to disk in any form — neither in the stored connection URI nor alongside it. In Connection String mode, unticking it also takes the credential out of the string that is stored, leaving `user@host`, and removes a password an earlier save had kept. The other gesture that forgets it is the Clear beside the saved-password line: deleting `:password` from the string by hand does not, because a string that names no password is read as leaving the stored one alone.
  - Monghoul asks for it the first time something needs a connection — connecting from the context menu, or simply expanding the connection in the tree — and remembers the answer until you quit the app, so one prompt covers every later query, sync and expand.
  - The prompt names the connection it is asking for. An empty password is a valid answer and is sent; cancelling stops without connecting.
  - A rejected password is asked for again, with a note that it was not accepted, up to three attempts per connect; a failure that is not about the password is reported instead of re-asking. Disconnecting forgets a remembered password, so a typo can be corrected by reconnecting.
- TLS can be enabled with an optional custom CA certificate and an option to allow invalid certificates, which also accepts a certificate whose hostname does not match. A CA path that cannot be read is reported by name, before dialling.
- A connection can reach the server through a SOCKS5 proxy, named in the connection string as the driver spells it: `proxyHost`, with `proxyPort`, `proxyUsername` and `proxyPassword` where the proxy asks for them. There is no form field for it; the options are read from the URI.
- SSH tunnels take a host, a port defaulting to 22, a username, and either a password or a private-key file; the required fields for the chosen method are checked before connecting.
- An SSH tunnel checks the SSH server's host key before it sends a password or a private key. The first connect or Test through a server shows the key type and its SHA-256 fingerprint and asks "Trust this SSH server?"; Cancel connects nothing and records nothing. The trusted key is saved with the connection, and a server that later shows another key is refused with both fingerprints named. Changing the SSH host or port drops the saved key. The connection editor's Security tab shows the saved key with a Forget button. An assistant cannot trust a key: its connect through an SSH server waits until the user trusts the key in the app.
- A tunnel that cannot be established reports the reason and the connection does not open. Tunnels close when their owning connection or connection test ends, and a cancelled attempt tears down a tunnel that was already up. Each tunnel listens on a free local port the system gives. Exports, imports, copies and generated data open their own tunnel the same way, and a Cancel during its connect stops it at once.

### 1.3 Database and collection visibility

- A connection can hide named databases or show only named databases.
- A connection can independently hide named collections or show only named collections.
- System databases are hidden by default. A newly created connection starts with `admin`, `config`, and `local` in its hidden list; editing an existing connection never adds them.
- "Show only named" with an empty list is treated as no filter, so an unfinished list does not empty the tree.
- Names are matched exactly; the lists are not patterns.
- The connection settings edit all of it in one tree select under "What the Tree Shows", the same for MongoDB, PostgreSQL and ClickHouse. The root lists the databases; a MongoDB database lists its collections, a PostgreSQL database its schemas and a schema its tables and views, and a ClickHouse database its objects. Each row has a checkbox, and checked means the tree shows the row. A checkbox is the row's own rule: clearing a database's checkbox hides the database and leaves its children's rule as it is. A container with hidden children shows the count beside its name, such as "2 hidden".
- The connection's databases and every container have a choice of what new objects do: "New databases show" (or collections, schemas, tables and views) keeps every object visible but the cleared ones, and "New databases stay hidden" shows only the checked ones. The connection's choice sits above the tree; a container's is in its row's menu, with Show All, Hide All and Add a Name. Changing the choice keeps the same rows checked.
- The tree select reads the lists the sidebar already loaded. A row that was never listed lists itself from the server when it opens, with a loading line and a Retry on failure, but only while the connection is open; otherwise it says the rest shows after a connect. A new connection says its databases show after it is saved and connected. The settings never connect by themselves.
- A name a rule holds that the server does not list shows as a row marked "not on the server", with a Remove button. A name can be typed into any container (Add a Name) and at the root ("Add a database by name", which suggests the databases the connection has loaded), so a rule can be written before the objects exist.
- The tree has its own scroll, a search field that keeps the rows whose name matches with the containers above them, and lists of more than 100 rows show 100 at a time with a "N more" line. A change that would put more than 1,000 names in one rule or more than 1,000 rules on a connection is refused with a message.
- The tree select works from the keyboard: the arrows move, Right and Left open and close, Space toggles a checkbox, Enter opens a row, and Shift+F10 opens a row's menu. A screen reader hears each row's name with "shown" or "hidden".
- MongoDB's collection filter for every database sits under the tree, closed while it is empty. Its title names its mode: "Collections hidden in every database" or "Collections shown in every database", with the count of names. A collection it hides shows in the tree with its checkbox off and "hidden in every database" or "not shown in every database", which opens that section. On ClickHouse, "Show system databases" and the tree's `system` and `information_schema` rows change together. On PostgreSQL and ClickHouse the connection's own database is always checked, with "always shown".
- The settings' rules replace the stored ones when the connection is saved. A save that changes only what the tree shows does not reconnect.
- Connection-level filters apply to the connection tree and to the tab's database selector, and to actions initiated from those surfaces. A tab whose database the filter hides keeps working, and its database selector keeps the database's name. The command palette leaves out what a PostgreSQL or ClickHouse tree hides; on MongoDB it lists hidden databases and collections, as before. Export Database lists every collection of the database, hidden ones too.
- Collection filters match by name across every database in the connection.
- Each database also has its own rule for its collections, and a collection shows only when the every-database rule and its database's rule both show it. On PostgreSQL each database has a rule for its schemas, and each schema a rule for its tables, views, materialized views and foreign tables; on ClickHouse each database has a rule for its tables, views, materialized views and dictionaries. Sequences, functions, procedures and types are not filtered.
- The tree's Hide and Show Again write the same rules (§2.1). Changing a rule there does not reconnect and does not load any list again. The menu of an "N hidden" row has Edit Hidden Objects, and the Edit link of a list the filter hides completely, which both open the connection settings at "What the Tree Shows".
- Visibility filters are organizational UI controls, not security boundaries. They do not grant or revoke MongoDB permissions and do not prevent raw query code from referencing a hidden database or collection.

### 1.4 Write protection

- Write protection can be enabled per connection.
- Protection can cover the whole connection or selected databases and collections. Leaving both lists empty protects everything.
- A write is protected when either its database or any referenced collection matches the configured scope.
- Protected operations include inserts, updates, deletes, bulk writes, drops, renames, creations, index changes — including search indexes — aggregation output stages, and changes to the database profiler (`db.setProfilingLevel()`).
- Before a protected operation runs, Monghoul identifies the destructive actions and requires explicit confirmation.
- Protection applies to every query execution entry point, including toolbar and keyboard execution, and to the aggregation builder's stage preview.
- The confirmation is raised from a scan of the query text, but it is enforced at the database driver, so a write a query sends through the app reaches the server only if the connection allows it or the user confirmed it. [The security model](docs/security-model.md#write-protection) lists what this does not cover. A destructive call the text cannot show — one written in bracket notation, reached through an alias or a variable method name, or sent as a raw `db.command` — is refused when it runs. Refusal names the operation, the target and the connection.
- The guard judges each command and pipeline in the form the driver sends. The app makes that form once, the guard reads it, and the driver sends the same copy, so a value that changes between the check and the send cannot carry a write past it.
- A bulk-write builder is refused when it is created, so the whole batch is one decision rather than a series of unseen statements.
- A raw `db.command` on a protected target is limited to commands known to be reads; anything else is refused rather than assumed safe. `db.runCommand` is the same door and is held to the same list, and `db.adminCommand` and `db.admin()` are refused outright on a protected database because admin commands cross databases. On a database that is not protected, `db.adminCommand` and `db.admin().command` are judged as raw commands on the `admin` database. On a connection with any protection, a command that changes the server rather than documents (`shutdown`, `killOp`, `setParameter`, replication, users and roles, `compact`) is refused from every database, by every route. `validate` is a read only without `repair` or `fixMultikey`. A run that you confirmed in the write protection dialog is sent with the guard off, so it can also send such a command: the dialog shows the whole query.
- A raw command is also judged by every database it writes to, from any database of the connection: an `aggregate` with `$out` or `$merge`, also under `explain`, a `mapReduce` output, `renameCollection`, `applyOps` and `bulkWrite`. A write into a protected database or collection is refused even when the command runs on an unprotected one. Command names match in any case. `copydb`, `clone` and `cloneCollection`, and an `applyOps` or `bulkWrite` whose namespaces cannot be read, are refused whenever the connection has write protection on.
- A second database opened from the same connection with `db.getSiblingDB` answers to that connection's protection for its own name, so it is not a way around protection on the tab's database. A collection's own `db` handle is the same guarded database, so it is not a way around protection either.
- An aggregation that writes is judged by BOTH ends: the collection it reads and the collection its output stage names, including when that names another database. Writing into a protected collection from an unprotected one is protected.
- The write stage is caught whether it was in the pipeline or appended to the cursor afterwards, and a database-level aggregation is covered as well as a collection-level one.
- Editing a field in place in the results, and deleting one or many documents from them, ask for the same confirmation on a protected target.
- A confirmation covers only the code the dialog showed. The application checks this before it runs a confirmed write from the results or a confirmed pipeline preview, and it refuses any other code, even on the same connection.
- Exporting the results of a query runs that query again without a confirmation, and under the guard: a write to a protected target in it is refused, not repeated.
- Protection also applies to administration actions started from navigation — dropping or renaming a database, dropping, clearing or renaming a collection, and creating, dropping or rebuilding an index — each of which names the protection in its confirmation before proceeding.
- Killing an operation from the Cluster Monitor is protected by the operation's own database and collection: Monghoul reads them from the server, and asks for the protected confirmation before it sends the kill.
- A rename is judged by the name it destroys, which is the original one.
- Rebuilding an index is the one such action with no confirmation of its own; it asks only when the target is protected.
- A whole-database action is treated as protected whenever any collection is protected, because dropping or renaming a database takes its collections with it.
- A drop-then-insert import targeting a protected database or collection requires the same explicit confirmation before the existing collection is dropped.
- Copying a collection or duplicating a database INTO a protected target requires the same explicit confirmation. The check is on the destination only: copying out of a protected connection writes nothing to it and is never questioned.
- An AI assistant can read which connections are protected and what the protection covers, and can never change it. A destructive assistant query aimed at protected scope always has to be approved by the user.
- Protected connections, databases, and collections are visibly identified in navigation and previews.

### 1.5 MongoDB Atlas

- Atlas clusters connect like any other deployment, through a `mongodb+srv://` string or through individual fields with the SRV option turned on.
- A connection is recognized as Atlas by its host, not by the connection string containing `mongodb.net` somewhere: a database, parameter, or lookalike domain carrying that text does not make a self-hosted connection an Atlas one.
- An Atlas connection can additionally store Atlas Administration API credentials, which is what unlocks Atlas-managed user and role administration for it. Either kind Atlas issues works — a project API key, or a service account.
- Credentials are stored per connection. Once saved, the dialog reports only which kind is connected, the project, and the resolved cluster; neither half of the credential is read back, and the secret half is kept encrypted on this device under the same key as the connection passwords.
- Monghoul can auto-detect the Atlas project from the cluster's hostname by searching the projects the credential can see, and reports the project and cluster it found. When nothing matches, it says so and asks for the Project ID, which can also be entered by hand.
- Saving validates the credentials against Atlas before storing them, and resolves the cluster name where it can.
- Failures are distinguished: invalid keys, a request Atlas denied — the current IP is not on the credential's access list, or the credential lacks the Project Database Access Admin role — and an unknown project.
- Replacing a stored credential is done by entering a new one; removing it asks for confirmation and states that the credential has to be re-issued in Atlas to reconnect. Once a service account's secret is replaced or removed, Monghoul no longer uses the access token it had kept for that account, so the old secret stops working at once instead of when the token expires. Deleting a connection drops every kept Atlas token.

---

## 2. Navigation and discovery

### 2.1 Sidebar

- The sidebar presents connections, databases, collections, indexes, schemas, and validation rules as a hierarchy.
- The sidebar is organized into three collapsible sections — Favorites, Pinned, and Connections — each showing how many items it holds. Collapse state persists across sessions.
- Until the first connection exists the sidebar is replaced by a get-started panel, "No Connections Yet": an Add Connection button with its shortcut, the "Anonymous usage analytics" checkbox with what it sends written under it, and a Settings button for tips, updates and schema analysis. The panel disappears once a connection is saved.
- The Connections section header offers Add Connection and New Folder while the pointer is over it.
- Databases are listed in case-insensitive name order as the connection reports them; collections are sorted alphabetically within each database.
- Databases and collections excluded by the connection's visibility filters do not appear in their list. A list whose children the filters hide ends with one row such as "3 hidden", closed whenever the tree is first drawn. Open, it shows the hidden children dimmed. They open, refresh and take their menus as shown rows do, and each has Show Again on its menu and as a button shown on hover and on the keyboard cursor. Whether the row is open is not saved.
- A connection's databases that are all its engine's system databases (MongoDB's `admin`, `config` and `local`, PostgreSQL's `postgres`, ClickHouse's `system` and `information_schema`) show no hidden row, so a new connection does not end with "3 hidden". Once another database is hidden, the row lists the system ones beside it. A list whose children are all hidden shows only its hidden row; a connection whose databases are all hidden system ones keeps the line that says the filter hides them, with Edit.
- Hide, on the menu of a database, a collection, a PostgreSQL schema, table, view, materialized view or foreign table, and a ClickHouse database or object, hides the row at once with no confirmation, because Show Again undoes it. Under a "show only these" rule Hide takes the name out of the list, and the last name hides every listed child. A PostgreSQL or ClickHouse connection's own database offers Hide off, with the reason, because the tree always shows it. A pinned collection's menu has neither row. Hide can be hidden in the interface settings; Show Again cannot.
- Show Again on a MongoDB collection that the every-database collection filter hides reads Show in Every Database, because that rule cannot show it in one database only.
- The hidden row is not drawn while the search filter has a term: search finds shown rows only. Revealing a hidden object from the command palette, a pin or a tab opens the hidden rows above it, so it shows dimmed in place. A PostgreSQL or ClickHouse system database hidden by the filter still says it is hidden.
- Search filters the full hierarchy, reveals matching descendants, and restores the previous expansion state when cleared.
- Search matches connection, database, and collection names, and highlights the matched text in the row without changing the spacing of the name. A matching database shows all of its collections; a matching connection shows all of its matching databases.
- The search field reports how many items match — counting every highlighted row, connections and databases included — and can be cleared from the field or with Escape. The count appears only while a term is present.
- The search term persists across sessions, and the field reappears already filtered.
- While a search term is active, folders are not drawn and rows cannot be dragged.
- Ctrl/Cmd+F focuses the search field when focus is inside the sidebar, selecting whatever is already there.
- A collection can be focused with one click and opened in a query tab with a double-click. A second double-click is ignored while the first tab is still being created.
- The tree is one keyboard stop. Tabbing into it puts the cursor on the active row, or the first; Up and Down move it; Right expands a closed row and moves into an open one; Left collapses an open row and moves from a closed row or a leaf to its parent; Enter expands or collapses the focused row, including a collection's indexes and schema; Space performs the row's primary action — opening a collection in a query tab, exactly as a double click does; Home and End go to the ends.
- Shift+F10 or the Menu key opens the focused row's context menu under the row, with focus on its first item. Escape closes it and puts the cursor back on the row.
- F5 refreshes the focused row: a connection's databases, a database's collections, an indexes row's indexes, or a collection's size and indexes. The key never reloads the app while the tree has focus.
- Refresh All, on a connection's menu or Shift+F5 on a row of the connection, lists every open level of that connection again from the server, top level first. On MongoDB that is its databases, its open databases and the index lists open under them; on PostgreSQL its databases, then the object kinds of its open schemas; on ClickHouse its databases, then their open object groups; then the columns of its open tables; on SQLite and Redis its one list. A collapsed SQL or Redis connection lists the levels left open under it again, so they show the server when it opens. One whose tree was never opened opens and lists its first level, as its F5 does. Shift+F5 works on every row of a connection, a Redis Browse keys or Command console row too. Each level shows its own "Refreshing…" and its own failure.
- The command palette's "Refresh all open connections" does the same for every connection whose row is open: a MongoDB connection only while it is connected, a SQL or Redis one even when its client went idle. It never connects MongoDB or asks for a password: a SQL tree whose password the session does not hold shows "Password needed" in the tree. A SQL or Redis connection you disconnected in this window and left open is skipped until it connects again. Its own Refresh All and Shift+F5 still refresh it. With nothing to refresh, a note says so.
- Several DDL statements in a row, such as a migration script, do not start one tree refresh each: while one runs, the next waits and covers every statement that arrived meanwhile.
- Arrow navigation wraps at both ends of the list, and the cursor survives moving focus to a row's own chevron.
- Expanding a connection, database, or indexes node loads what it needs on demand. If the connection does not store its password, expanding asks for it and then loads.
- A list the tree already has is shown at once when its row opens, and is checked again in the background if it was listed more than five minutes earlier or a write in the app may have changed it. A document edited, inserted or deleted from the result view counts as such a write, in the same way as a query. A database or collection made outside the app appears without a manual refresh. The time a list was listed is saved, for a collection's index list too, so a list listed recently is not fetched again, also after a restart. An empty database or collection list then says "No databases" or "No collections" at once. A background check never connects, never asks for a password and never shows a message unless it fails; its spinner appears only if it takes longer than half a second.
- After you change a connection's address, login, TLS, SSH or proxy settings, the tree hides the lists it read from the old server, and the lists that are open load again from the new one. A missing password or an untrusted SSH key is asked for once. A timeout, read preference or result limit change keeps the lists.
- Disconnecting, deleting or editing a connection while the tree loads one of its lists stops the load quietly: no error shows, and the list keeps the rows it had.
- Connection, database, collection and indexes rows show a refresh button while the pointer is over them or the keyboard cursor is on them. Its tooltip says what it refreshes and when the list was last checked. While the row is busy the button spins and stays visible, and the row keeps its icon. A refresh shows no success message; the list changing is the answer.
- Refreshing a connection also checks every open database of that connection. Refreshing a connection that has no open client connects it first, asking for the password if it is not stored, so the row then shows it as connected.
- Refreshing a collection recalculates its size and refreshes its indexes, the same work as the refresh-collection shortcut, without that shortcut's success message.
- An open connection or database with nothing to show says why, on a line of its own: it has no databases or collections, with an action to create one; the connection's filter hides all of them, with an action to edit the connection; or it could not be loaded, with the reason and Retry. When a check fails and saved rows exist, the rows stay and the line says they are the saved list, with Retry. Enter on the line runs its first action. A failure on an open row is shown there rather than as a message; a refresh of a closed row that fails still reports it.
- Opening or checking a list never re-opens a row that was closed while it ran.
- Revealing a row from elsewhere — the command palette, a deep link, an assistant — loads the same way, with the same failure report and the same password prompt. The revealed row is scrolled into view, highlighted, and the highlight clears after two seconds.
- The focused collection can be refreshed together with its statistics and indexes from the refresh-collection shortcut. When no tree item is focused, the active query tab supplies the target. The shortcut reports success or failure, and works while the sidebar is hidden.
- Clicking elsewhere clears the focused row; clicking another collection moves the focus to it.
- Connections can be reordered. A connection added while the tree is open appears at the end.
- Databases and collections can be dragged to a different destination to start a copy operation with that destination preselected. They are draggable only for that: a row lights up as a destination only where the copy would actually go — another connection, or another database on the same one — and nothing else in the tree responds to the drag. Their own database, folders, and the root level offer nothing, and no reordering line is drawn.
- Connection and database headers remain visible while scrolling through their descendants, also when the connection is inside a folder. Folders scroll away.
- The collection belonging to the active query tab is marked in the tree.
- A connection's icon names its engine, in the connection's own color or, with none, the theme's. MongoDB, Redis and SQLite show their logo. PostgreSQL shows a database cylinder and ClickHouse a cube, because their trademark policies do not allow their logos here. A small dot at the icon's top right shows that the app holds an open client for it. The icon and the name stay at full strength either way, and screen readers hear "connected" or "not connected".
- Write-protected connections, databases, and collections carry a shield mark on their icon.
- A collection's children are its indexes, plus a schema row once the collection has been analyzed and a validation row once it has a validator. The indexes row carries the number of indexes; the validation row carries the rule's level and action.
- Previews follow the keyboard cursor as well as the pointer, and clear when focus leaves the tree. A preview appears after the pointer has rested on a row for a moment, and the row is measured when the preview appears rather than when the pointer arrived.
- Hover previews summarize:
  - Connection identity, topology, security, settings, data size, and protection scope — connected or disconnected, host, database and collection totals, server version, replica set, read preference, authentication method, TLS and SSH use, result cap, timeout, whether auto-explain is off, and what write protection covers.
  - Database collection counts and storage statistics — uncompressed size, size on disk, index size, and when they were last calculated.
  - Collection document, storage, schema, index, validation, and protection information — document count, size on disk with average document size, when the schema was analyzed and over how many documents, index count and total index size.
  - Index definitions, flags, sizes, and usage — keys and direction, unique, sparse, partial and TTL flags, size, and operation counts since a given time. The indexes row previews the whole list with its total size and total operations.
  - Schema coverage, field types, and analysis status.
- Statistics a preview has never been given are simply absent from it; nothing is shown as zero.
- The sidebar can be resized and hidden, with Ctrl/Cmd+B toggling it.
- Width, visibility, section collapse state, item order, and tree expansion state persist across sessions, including when the change is made moments before the window closes.
- Opening a side drawer never hides the sidebar. A drawer narrows the workspace to make room and covers nothing, so the whole workspace stays visible while a theme is being edited.
- One side drawer is open at a time. Opening Settings, AI Activity or the theme editor closes whichever was open.
- A drawer takes its own width or a third of the window, whichever is smaller, so it can never take the window from the workspace. Below its own floor a drawer shows what it is instead of a squeezed version of its contents.

### 2.2 Contextual actions

- Every row has a context menu, opened at the pointer. Right-clicking a pinned collection row gives the same menu a collection row gives. A pin whose collection is no longer on the server offers only Copy Name and Unpin.
- A menu acts on the row it was opened on. When that row goes while the menu is open (a collection dropped elsewhere, an index removed, a pin removed, a tab closed), the menu closes and its items do nothing.
- **Menus work from the keyboard everywhere.** Shift+F10 or the Menu key opens the menu of the focused element (a tab, a pinned row, a result table's focused cell, the tree's row), and the menu takes the focus. In a submenu such as Snippets, ArrowRight or Enter moves into its rows, the arrows move inside it, and ArrowLeft or Escape goes back.
- A menu that opens from a button or a row near a window edge opens on the other side of it when that side has more room, so it does not cover what opened it. A menu with room on neither side stays 8 px inside the window and scrolls. A menu opens inside the window also when the button that opened it is scrolled out of view.
- A menu item that is off can say why: hovering it shows the reason, a screen reader reads it, and the arrow keys stop on it. A feature hidden in the interface settings hides its submenu rows too.
- Text fields (inputs and text areas) keep the system's own Cut, Copy and Paste menu.
- Connection actions include connecting or disconnecting, creating databases, refreshing, editing, deletion, Cluster Monitor, user management, and database import. The refresh items of the connection, database and indexes menus show F5 as their shortcut, and a connection's Refresh All shows Shift+F5. On a connection that is not connected, the items that connect first say "Connects first".
- The command palette's Mod+Enter on a connection or a database refreshes it the way F5 and the menu's Refresh do.
- Database actions include creating, importing and refreshing collections, database export, the Database Map (§9.6), size calculation, Copy Name, rename, and drop.
- On a MongoDB connection the items are named as follows. Connection: Connect or Disconnect, Sign Out (OIDC only), Refresh Databases, Refresh All, Create Database, Import Database, Cluster Monitor, Manage Users, Edit Connection and Delete Connection. Database: Create Collection, Import Collection, Refresh Collections, Export Database, Database Map, Calculate Size, Copy Name, Rename and Drop Database. Collection: Open, Snippets, Schema, Show on Database Map, Calculate Size, Pin or Unpin, Import into Collection, Export Collection, Generate Data, Create Index, Validation Rules, Copy Name, Rename, Clear All Documents and Drop Collection. The rows of PostgreSQL, ClickHouse, SQLite and Redis are in §21.3, §22.2 and §23.2.
- Collection actions include open, snippets, import, export, generated data, pinning, schema analysis, Show on Database Map, size calculation, index management, validation, Copy Name, rename, clear, and drop. Copy Name puts the database's or collection's name on the clipboard and says so.
- A collection can be copied to another MongoDB collection by choosing that destination in its export flow.
- Index, schema, and validation nodes expose actions relevant to their type. Clicking a collection's schema row opens its Schema view.
  - The schema row offers Open Schema; the validation row offers editing and removing the rules; the indexes row offers creating an index and refreshing the list; a single index offers rebuild and drop.
- The size action reads Calculate Size until statistics exist and Recalculate Size afterwards. Pinning reads Pin or Unpin according to the collection's state, and the pinned collection shows in the Pinned Collections section.
- Destructive actions — dropping a database, dropping or clearing a collection, deleting a connection, dropping an index, removing validation — ask for confirmation first, naming the connection, database, and collection involved.
- Where write protection covers the target, the confirmation says so before proceeding. Rebuilding an index asks only when the target is protected, because a rebuild drops and recreates it.
- Every action reports its outcome, showing a spinner on the affected row while it runs and a message when it finishes or fails.
- Secondary context-menu actions can be hidden individually through interface visibility settings.
- Collection snippets provide reusable query templates. Choosing one opens a query tab on that collection with the snippet's code, with the collection's name substituted into it. The name is escaped for where it stands in the code (a quoted string, a template string, a comment or plain code), so a name with a quote, a backslash or a backtick still names that collection and nothing more.
- The snippet submenu lists every snippet except the default one and ends with Customize…, which opens the snippets manager.
- One snippet is the default query: it is what opening a collection, double-clicking it, or opening a pinned collection writes into the new tab.
- Users can create, edit, reorder, choose a default, remove, and restore built-in snippets.
  - Each snippet has a name, an optional description, and code; `{{collectionName}}` in the code is replaced with the target collection's name.
  - Edits save automatically a moment after typing stops, and the code is formatted on save; code that cannot be formatted is saved as typed. A snippet with a blank name or blank code is not saved.
  - A snippet saved with a credential in its code says so once per snippet, and is stored exactly as written.
  - Snippets are reordered by dragging, and the default is chosen with a star on its row.
  - The default snippet cannot be deleted; attempting it reports the refusal and leaves the snippet selected.
  - Restoring defaults replaces every snippet with the built-in set and asks for confirmation first, warning that it cannot be undone.

### 2.3 Pinned collections and favorite queries

- Collections can be pinned for quick access and retain their normal collection actions and previews.
- Pinning the same collection twice changes nothing, and the same collection name in another database or connection is a separate pin.
- Favorite queries preserve their name, connection, database, code, result view, chart configuration, table state, tree-view state, page size, and read preference.
- A favorite can carry a description of up to 500 characters saying what it is for. The command palette's preview shows it, and the sidebar row's tooltip carries it under the name.
- Markdown notes can be saved as favorites alongside queries and reopen as markdown tabs, and are labelled as markdown in the list.
- Opening a favorite restores its saved state, and reuses the favorite's tab if it is already open rather than opening a second copy. The sidebar and the command palette open a favorite the same way.
- Opening a favorite query with no connection asks for one: the picker lists the connections, keeps the saved database (editable), and "Keep this connection" (on by default) gives the favorite the pick. The tab it opens never runs the query, with auto-run on or off; Cancel opens nothing. Assign Connection, in the row's menu and on Ctrl/Cmd+Enter in the command palette, gives the favorite a connection without opening it.
- A favorite that an AI client saved opens without running, so you read the query and press Run. Its row's tooltip says so. Updating its query from the tab makes it yours, and it then opens as your other favorites do.
- A favorite's row has a context menu: Open, Assign Connection, Copy Query, Edit and Delete. A markdown note's menu has Open, Edit and Delete.
- Opening a favorite records when it was last used, which orders the list and is shown in the command palette.
- Favorites can be created, edited, updated, removed, searched, and reordered. The favorite's row in the sidebar opens an editor for its name and its description.
- Favorite and pinned rows expose their actions on hover — edit and remove for a favorite, unpin for a pinned collection — and those buttons never open the row.
- Favorites are listed in their manual order, and by most recently used within it; pinned collections are listed in their manual order, newest first within it.
- A favorite saved with a credential in its text says so, once, and is stored exactly as written. Monghoul removes a credential from what it records by itself, such as the operation log, and never from a query the user chose to keep.
- Removing a favorite unlinks any tab that was saved from it; the tab stays open.
- Both sections filter with the sidebar's search field, matching the item's own name and its connection's name, and disappear entirely when nothing in them matches.
- With nothing saved, the Favorites section explains that queries and markdown notes can be saved there.
- Pin and favorite changes appear in every open Monghoul window.

### 2.4 Sidebar folders

- Connections, pinned collections, and favorite queries can each be organized into folders. Folders belong to one section and cannot be shared between sections.
- Folders support arbitrary nesting, reordering, renaming, collapse, expansion, and deletion. A folder can be renamed in place by double-clicking it.
- A new folder is created from the section header, also while the section is empty, or as a subfolder from a folder's own row, and starts named "New Folder" ready to be renamed.
- Renaming commits on Enter or on leaving the field, and cancels on Escape; a blank or unchanged name cancels. A folder name is limited to 100 characters.
- Each folder row offers a new subfolder, a rename, and a delete while the pointer is over it, and shows how many items it contains while it is collapsed.
- A folder cannot be moved into itself or into one of its own descendants, and only folders can hold other items.
- Deleting a folder asks for confirmation first, naming the folder and how many items it holds, and returns those items to the section root without deleting them. Only the folder's direct children move, so deleting a folder that holds subfolders loses that level of nesting.
- Items and folders can be moved between the root and folders by drag and drop. Dropping onto a folder puts the item inside it; dropping between rows inserts it there; dropping below the last row moves it to the section root.
- Folder collapse state and ordering persist across sessions, and are shared by every open window.
- Search presents matching items without folder grouping.

### 2.5 Command palette

- The command palette opens and closes with Ctrl/Cmd+K, and also closes with Escape or a click outside it.
- Fuzzy search covers open tabs, recently closed tabs, connections, databases, collections, favorite queries, the objects of PostgreSQL, ClickHouse and SQLite connections that the sidebar has listed, and the databases and pinned keys of Redis connections (§23.4), and ranks pinned collections and objects above unpinned ones.
- Tab and favorite search includes query code as well as titles. Code is matched only from three characters, and only as a literal run of text.
- Results are grouped by kind, and the groups are ordered by their best match — so the first row in the list is the best result, and the one Enter opens.
- Results identify matching text and show a matching code excerpt when applicable. A result that matched on its path or inside its code — rather than on its own name — says which.
- Results can be filtered by category, with a live result count per category. The categories are Open Tabs, Favorite Queries, Objects (collections), Locations (databases), Connections, Recently Closed and Commands. The footer reports how many the filter is showing out of the total. Tab and Shift+Tab cycle through the categories, and clicking a category keeps the cursor in the search box.
- A connection filter narrows the results, the recents and the category counts to one connection. Its choices are All connections, Current connection (the current tab's, when it has one) and each connection of every database type. Every open starts at All connections, and the palette never applies a connection by itself. A connection removed while chosen stays chosen as "Unavailable connection" until you change it.
- A Database type filter beside it narrows the results, the recents, the counts and the "Showing 50 of N" line to one engine: All types, MongoDB, PostgreSQL, SQLite, Redis or ClickHouse, for the engines you have connections of. It is not shown when all connections are of one engine. Alt+T moves to the next type, and back to All types, and the footer shows that key. Choosing a type clears a chosen connection of another engine. Every open starts at All types. Commands are never filtered by type.
- **SQL objects come from the cache the sidebar's listings wrote, never from the server.** Tables, views, materialized views, foreign tables and dictionaries are listed, and for PostgreSQL also sequences, functions, procedures and types when the sidebar has listed them. Objects of system schemas and databases are listed only for a connection that shows them in its tree, and the objects of a database the connection's database filter hides are not listed, except the connection's own database. Each object row shows its kind with the sidebar's icon for that kind, the icon's tooltip names the kind, and a screen reader hears it with the row's name. Where the list holds two kinds with lookalike icons, such as a function and a procedure, or a table and a MongoDB collection, those rows also show the kind as a tag. Equal names in two schemas, two connections or two engines are separate rows, and each overload of a function is its own row with its arguments in the title, such as `order_total(order_id integer)`. A pinned object is one row with its cached object, marked with a star; a pinned object the cache has no row for is still listed by its name, and one a listing found gone says "unavailable". The palette reads at most 10,000 objects or 4 MiB of their names.
- Enter on a table or a view opens Browse, which runs its SELECT once, as the sidebar's Browse does. Ctrl/Cmd+Enter opens the same SELECT draft and runs nothing. Enter on a function, procedure, sequence or type opens its details window, which reads the server's catalog and runs nothing; in a detached window it opens there. Ctrl/Cmd+C copies the object's quoted name as the sidebar's Copy Name does, with a routine's argument types.
- The preview of a SQL object shows its kind, its connection, database and schema, when the cache saw it, what the cache knows of its schema or database (complete, still being listed, possibly out of date, or which kinds of it were never listed), a PostgreSQL relation's estimated row count and a routine's arguments. It shows no definition text, and it names what Enter will run.
- When the cache does not hold the whole catalog of a SQL connection in the filters, the palette says "Search covers cached items." above a list that shows a SQL object or connection, or above any results when the cache read stopped at its limit, with Open catalog, which shows the connection in the sidebar and lists nothing by itself. The cache holds the whole catalog of a parent when each kind the connection's tree shows there was listed: with "Show all object types" on, a PostgreSQL schema whose functions were never listed is not whole, and the note names the kinds that are not cached yet ("Functions and types are not cached yet."). Ctrl/Cmd+O runs the note's action from the keyboard, and the button shows that key. A search that finds nothing says "No matching cached items.", "This catalog is known empty." for a connection whose listings found nothing, or "Nothing is cached for this connection yet." for a connection never listed. The palette never says an object does not exist. If the cache cannot be read, the palette says so and offers Retry, which reads the local cache again.
- At most 50 results are listed. When more match, the palette says how many cached matches there are and asks for a narrower term. Results that rank the same keep a fixed order.
- The selection stays on the row you chose, or on the best row the palette showed you, while that row is listed. When it leaves the list, for example because its tab closed, nothing is selected until you move with the arrows or the pointer, click, or edit the search or a filter, so Enter cannot open the row that took its place.
- Every row shows what distinguishes it from a row with the same name: which panel an open tab is in, how long ago a tab was closed, when a favorite was last used and what its description says. Tabs are drawn with an icon for their kind — query, note, JSON viewer, cluster monitor, users, database map. Nothing opens a new JSON viewer tab; one restored from an older version still opens.
- The tab currently on screen is labelled "current" and never wins the default selection; a database whose collections have never been loaded is labelled "not indexed".
- **A preview pane shows the selected result before you open it.** A tab or favorite previews its saved code with the search term highlighted, at most 40 lines and 16 KiB, and says when it shows only the start; a collection previews its document count, size, indexes and analyzed fields; a database previews its collections; a connection previews its host and databases, and a SQL or Redis connection its engine and the cached databases its tree shows; a command previews what it does. The preview reads only data the app has already loaded, so it never waits and never issues a request. Ctrl/Cmd+Y hides it, and it returns on the next open.
- A preview describes what it cannot show rather than appearing empty: a collection with no cached statistics or schema says so, a cluster monitor or user-management tab says it has no saved query, and a connection is described by host and port rather than by its connection string.
- With no search term, the palette shows one recency-ordered list mixing open tabs, recently closed tabs and favorites — most recent first, at most ten. The tab you are currently on is left out.
- Typing a prefix narrows the search: `>` for commands, `@` for objects (collections), `#` for locations (databases). The prefixes are listed under the recents so they can be found, and the active prefix is named beside the search box.
- A prefix with no term browses everything of that kind rather than searching.
- `>` lists the app's keyboard commands — only the ones whose surface is currently available — with their current shortcuts, and runs one on Enter. Commands never appear in an unprefixed search.
- A command that acts on the current tab, such as Run query, Clone tab or Format code, is listed only when the current tab is of a kind it acts on, and its row and preview name that tab. If the current tab changes before the command runs, it runs nothing and says so. Under a connection filter, such a command is hidden when its tab is on another connection.
- The result viewer's five commands (Search results, Copy cell / rows, Select all rows, Edit focused document, Toggle preview drawer) are listed while the current tab shows a result table or tree, and act on it. A command with nothing to act on, such as a copy with no selection and no focused cell, says it is not available.
- Four commands open the Operation Logs window, and do nothing else: they read no database, connect nothing and retry nothing, and no log entry is ever a palette row. Open Operation Logs opens All. Failed connection attempts sets Type Connections and Status Error for every connection. Logs for current connection and Connection attempts for current connection open the window, or set Type Connections, on the current tab's connection, and are listed only over a tab with a connection. Their preview names the scope, such as "Connection attempts for Orders (PostgreSQL)". A connection that was deleted makes the row say so, and Enter runs nothing. None has a shortcut until the user binds one, and a detached window lists none.
- The palette's own shortcut, Escape, and switching to a tab by number are not offered as commands. A command whose surface has closed since the palette opened says so instead of doing nothing.
- Choosing an item switches to it, opens it, restores it, or reveals it in the sidebar. Enter never syncs over the network: for a database and a connection, re-syncing is Ctrl/Cmd+Enter, and a database whose collections have never been loaded says so on the row.
- The palette also opens in a detached window with Ctrl/Cmd+K. There it has no database or connection rows, and a row that opens or shows a tab does it in the main window and brings that window forward. A collection, a Browse or a saved query opened there runs on open in the main window, as from the main window's palette.
- Selecting an open tab that lives in a detached window focuses that window rather than opening a second copy. Restoring a closed tab puts it back in the panel it was closed from. Opening a collection creates a query tab titled `connection:database:collection`, as the sidebar does, and reveals the collection in the sidebar.
- A new tab opens in the focused panel, whichever half of a split layout that is.
- Enter on a database whose collections have never been loaded reveals it and loads nothing; Ctrl/Cmd+Enter loads them.
- The selected row's available actions are listed in the footer, with the right modifier for the platform. Ctrl/Cmd+C copies the selected query, or a collection's `database.collection` path, without closing the palette and confirms the copy. A name that holds anything other than letters, digits, `_` and `-` is quoted in the path, so `order.items` copies as `shop."order.items"`.
- Copying is offered only where there is something to copy, and Ctrl/Cmd+C leaves a selection inside the search box alone.
- Each open starts fresh — empty search box, no category filter, no carried-over selection — and re-reads the open and recently closed tabs.
- The palette supports keyboard navigation and describes the selected action before execution.

---

## 3. Query authoring and execution

### 3.1 Code editor

- Query tabs provide a JavaScript editor with syntax highlighting, configurable font size, theme integration, undo, and responsive layout.
- Long lines soft-wrap, indentation is two spaces, and there is no minimap. Line numbers are hidden when the editor is too narrow for them.
- Editor colours, font family, size and line height follow the active theme, and a font or colour edited in the theme editor is applied to open editors as it is changed.
- Code can be formatted on demand from the editor or the keyboard. A format button sits in the editor's top corner, in an empty row above the first line so it never covers code, and is brighter while the editor has focus. A click formats, and Shift+Alt+F formats from inside the editor.
- Formatting replaces the editor contents as a single undo step. Code that cannot be parsed is left exactly as written, and nothing is reported.
- Formatted code uses single quotes, semicolons, two-space indentation, a 100-character width, and no trailing commas.
- Formatting MongoDB method chains produces readable multiline code without changing behavior: a chain of three or more calls is broken one call per line, with the continuation lines indented.
- The editor reports syntax and type errors inline against the query environment's own declarations.
- Constructs that are valid in the query environment but not in a bare script are not reported as errors: a top-level `return`, and a name declared at the top level of one tab that another tab also declares.
- Type checking is real: a stage given the wrong kind of value, an operator missing a required option, and a shell-style projection are all reported. A field the sampled schema never saw is not an error — the schema is treated as an open set — while a field it does know carries its type, so misusing that field is reported and the message names the type expected.
- A status indicator reports whether IntelliSense is still loading or ready and disappears shortly after it is ready; it gives up after a bounded wait rather than spinning forever.
- Generated queries are formatted before being placed in a new tab.
- A tab opened for a collection places the cursor inside the first empty `.find({})`, so the filter can be typed immediately.
- Code written into a tab from outside the editor — by an AI assistant, or on returning from the aggregation builder — replaces the editor's contents in place and stays undoable. Stored code that is empty never overwrites what is in the editor.
- Switching from the aggregation builder to the code editor formats the generated pipeline first; a pipeline that cannot be formatted is carried across unchanged.
- Queries and Markdown notes autosave as they are typed, and so does the aggregation builder's pipeline. A save that fails marks its tab Not saved, with the reason as the mark's tooltip, for as long as the saves fail, and the next save that works clears the mark. The first failure also shows a message with its reason: "Could not save the query", "Could not save the note" or "Could not save the pipeline", once and not at every failed attempt. The text or the pipeline stays to be saved again. Every Run waits for the query's save, whether it starts from the toolbar, the keyboard or the tab strip, and stops with "The query was not run" when the save failed. Cloning a tab and saving or updating a favorite wait for the save too. They stop with "The tab was not cloned", "The favorite was not saved" or "The favorite was not updated", and the message says why: the query could not be saved, or it was saved from elsewhere while you edited it.
- Markdown notes save at once, with no delay. Switching away from the tab or moving it drops no text.
- When an AI assistant or another window saves a query's code while the user edits it, a banner in the query tab says "This query was saved from elsewhere while you edited it." **Use theirs** loads the saved text. **Use mine** saves the text in the editor over it.
- Each tab keeps its own editor contents and its own code-or-builder mode, and both survive switching away from the tab and back.

### 3.2 Schema-aware autocomplete

- Autocomplete covers the complete MongoDB 8.x operator surface: every aggregation pipeline stage, expression operator, accumulator and window operator, every query and update operator including the geospatial shape specifiers and the array modifiers, plus collection and cursor methods, BSON constructors, JSON Schema keywords, and system variables.
- Operators introduced by recent server releases are included, among them the hybrid-search stages and the score, ranking and normalization operators that accompany them.
- Accumulators are offered wherever they are valid — grouping, bucketing, faceting and windowing — and the window operators are offered inside a window.
- Suggestions use the active database's collection names, analyzed field paths, field types, and enum values. A field's known values are offered wherever a value for it is written — a direct comparison, an `$eq` or `$ne` value, an `$in` or `$nin` array, a `$set` value, a nested path — and never for a different field or a different collection.
- Field names are never offered where a string value belongs, since accepting one would produce a filter matching the field's name.
- The editor understands the shell shorthand as well as `db.collection('orders')`: typing `db.` suggests the database's collections, and `db.orders` carries the same analyzed document type the explicit form does. A collection the schema does not cover still resolves rather than being reported as an error.
- Nested fields are disclosed progressively as a path is typed. A filter, a sort and a projection name a nested field with a dotted key, so in a filter and at a `$match`, `$sort` or `$project` stage's keys, in the query editor and the aggregation builder, a typed word also offers the nested paths that contain it: `payment` offers `payment.method` and `payment.paidAt` after `payment`. A dotted key is inserted in quotes.
- Each field is listed once. A collection method's own filter, such as `find({ })` or an element of its `$or`, takes its field keys from the editor's types of that collection, which `db.collection('orders')` and `db.orders` carry; `db.getCollection('orders')` carries none, so there the analyzed fields are offered as at any other key.
- Suggestions adapt to the syntactic position, field type, aggregation stage, and referenced collection. Inside a geospatial operator, the shape specifiers lead.
- Inside an operator's body, its own options are suggested — `$lookup` offers `from`, `localField`, `foreignField`, `let`, `pipeline` and `as` — with the required ones marked and listed first, and each carrying a short description of what it does.
- The options offered are those of the innermost operator the cursor sits in, so a date operator nested inside a filter offers the date operator's own. They are offered where a key is written, not where a value is.
- Stage editors in the aggregation builder offer the same option keys as the code editor.
- An option whose value is one of a fixed set suggests that set — merge behaviours, bucket granularities, score normalizations, fill methods, date format specifiers, timezones, week starts and the metadata `$meta` reads. Each set belongs to the option that has it, so an ordinary field that happens to share the name is not offered it. The same holds for the keys whose value is a collection name: `from`, `into` and `coll` are offered the database's collections inside the stages that mean them that way, and a projected field of the same name is offered field references instead.
- A position is offered only what MongoDB accepts there. A `$match` predicate is offered query operators rather than aggregation expressions, a computed projection the reverse, a `$sort` value only `1`, `-1` and `$meta`, and a `$jsonSchema` the JSON Schema vocabulary. Where a stage's single option takes a query document — `$geoNear`'s `query`, `$graphLookup`'s `restrictSearchWithMatch`, an `arrayFilters` element — that option is offered query operators.
- An options argument is offered the driver's option keys, not field names: `find`'s second argument offers `projection`, `sort`, `limit` and the rest, which is also the only spelling the query environment accepts there.
- Sub-pipelines are offered only the stages they may contain: `$out` and `$merge` are absent from every one of them, a `$merge` pipeline that runs on a match is offered the six transformation stages it accepts, and a hybrid-search input pipeline is offered only the selection stages that may appear in one.
- A pipeline written on a database rather than a collection is offered only the stages that need no underlying collection, and it is offered them at its first position; a collection's pipeline is offered the rest. Both spellings of a collection — `db.collection('orders')` and the shell shorthand `db.orders` — are treated the same.
- A stage that has to be first is offered only at a pipeline's first position, and a stage that has to be last ends the pipeline: after `$out`, `$merge` or the change-stream split stage, no further stage is suggested. A view's defining pipeline is offered neither the write stages nor the search stages, and it is treated as running on the collection it names.
- A replacement document is offered no operators at all, because MongoDB rejects them there; the same is true of a document being inserted.
- An operator key written in quotes completes as one, which is how a formatter writes any key containing a dot.
- Nothing is suggested inside a string, a comment, or a regular expression. A query written inside a template-literal hole is still completed.
- Context is judged by the operators the cursor is actually inside, so an operator that has already been closed does not change what is suggested afterwards.
- Pipeline stages are suggested where a stage belongs, and not inside the body of an operator within one, nor in an array that merely looks like a pipeline — a field named `pipeline` in a projected document, or the documents given to `insertMany`. An update written as a pipeline is offered stages rather than update operators.
- The stage editors and the code editor offer the same operators at the same position.
- In the aggregation builder, indexed fields and valid compound-index continuations are prioritized in relevant match and sort contexts.
- Aggregation suggestions track fields introduced, removed, grouped, projected, joined, replaced, faceted, or unioned by earlier stages.
- What a query RETURNS is typed from the query, so a script that continues past it is offered the fields that actually survived: a `find` projection narrows its documents, and a pipeline is folded stage by stage — `$project`, `$group`, `$count`, `$facet`, `$bucket` and `$unset` reshape the result, `$addFields`, `$set` and `$lookup` add to it, and the cursor's own `.project()` and `.group()` shorthands behave as the stages they append. A grouping key carries its own shape, so grouping by a field gives that field's type and grouping by a document offers the keys it names; an accumulator whose result cannot vary carries its type too — `$sum`, `$avg` and `$count` are numbers, `$push` is an array — while one that depends on the expression inside it stays untyped. Where a stage's output cannot be derived — a computed `$replaceRoot`, a pipeline held in a variable, a stage newer than this release — the whole document is kept rather than guessed at, so the editor never reports valid code as an error.
- Foreign collection schemas inform lookup and graph-lookup results, including sub-pipeline output.
- **The Database Map's relationships (§9.6) order `$lookup` suggestions**, once the database has been scanned. They change the order and the details of what is offered, and add nothing a position would not otherwise take.
  - `from` lists the collections related to the queried one first, either way, strongest first, each marked as a verified, likely or confirmed reference.
  - Once `from` names a related collection, `localField` and `foreignField` put the two fields of that relationship first.
  - Where a stage belongs, a `$lookup` snippet is offered for each relationship: "customers via customerId" writes the whole stage; its "one document" variant adds an `$unwind` that keeps the documents with no match; and a relationship pointing at the queried collection is offered as a reverse join ("payments of each order"). The details say what the scan found and that it came from the map.
  - The order applies only while the documents are still the collection's own: not after a stage that reshapes them, such as `$group` or `$project`, and not inside a sub-pipeline.
  - The relationships are read when the tab has its database and when a scan or a verdict changes them, never on a keystroke. A database never scanned gets exactly the suggestions it got before.
  - In the aggregation builder the same order applies to the stage editors and to the lookup helper's collection and field lists.
- Variables defined by let, lookup, map, filter, and reduce are suggested only where they are in scope.
- Every suggestion can include documentation describing its type, meaning, and context, and every one of them inserts something runnable rather than a bare name: a stage inserts a stage with a placeholder body, a comparison operator inserts a typed placeholder, and the insertion replaces the brace and `$` already typed rather than doubling them. A cursor method replaces the dot it was triggered from.
- Suggestions are ordered by what the position is for rather than alphabetically: a filter lists the collection's fields with `_id` first, typing `$` puts the comparison operators at the top, a predicate on a numeric field leads with the numeric comparisons, and a pipeline position leads with `$match`.
- Field matching is by substring rather than prefix, so `st` offers both `status` and `customerId`, and a field already typed in full still offers itself.
- Accepting a nested field replaces the whole dotted path rather than appending to it.
- A field key is inserted quoted where a key is being written and bare where the cursor is already inside a string; a field reference is inserted with `$` where MongoDB reads a reference and without it where MongoDB reads a plain name.
- Reaching a position by typing `{` offers the same list as typing `$` there.
- Typing `$$` inside a string offers the system variables, alongside any variable in scope.
- Suggestions open on `.`, `$`, `:`, `(`, `'` and `"`, and on request. Typing on into the middle of an existing word does not reopen them.
- Each tab is completed against its own connection, database and schemas; suggestions never come from another open tab.
- When schema data is unavailable, the editor strip says so and offers to analyze. A collection with no documents is reported as having nothing to analyze, rather than as a missing schema.
- Schema-aware suggestions are advisory and never block query execution.
- If schema data is stale, incomplete, unavailable, or cannot be refreshed, MongoDB language completions remain available while schema-dependent field, enum, foreign-collection, and index suggestions may be incomplete or absent.
- Autocomplete must leave its loading state after a bounded wait and must not present inferred schema as validation of the query.
- Re-analyzing a collection at a different sample size updates the editor's types; the previous analysis is not kept.
- Automatic schema analysis (§9.1) also analyzes the referenced foreign collections whose schemas autocomplete needs.
- A strip under the editor, in the aggregation builder as well as the code editor, speaks about the schemas of the collections the query references. It sits in the layout and never covers the code. It shows one state at a time: an analysis the user started, with its time and a Cancel; a missing schema, with Analyze, Open schema, and the reason the last background try failed; a schema that may have changed, with its reason and Re-analyze, while automatic analysis is off; and a collection with no documents.
- The strip names collections individually up to three and counts them beyond that. Every state can be dismissed, and a dismissed state returns when the schema behind it changes.
- Analyzing from the strip samples at least 100 documents, and each collection's analysis appears in the operations panel with elapsed time, progress, and a Cancel. Analyses started automatically in the background do not appear there, show no strip while they run, and never raise a toast.
- A schema analysis cancelled by the user is not reported as a failure.

### 3.3 Query environment

- Queries run against the database selected in the tab through the db object.
- A collection is reached as `db.collection('orders')` or with the shell shorthand `db.orders`. The shorthand chains and writes exactly as the explicit form does, and the result panel labels itself with the collection either way.
- The shorthand yields to a real driver member, so a collection whose name is one of those — `stats`, `admin`, `command`, `aggregate`, `collection`, `databaseName`, or any of the shell helpers below — needs the explicit form.
- The query environment is the MongoDB Node driver, not the mongo shell. A projection passed as `find`'s or `findOne`'s second argument — shell syntax — is refused with a message naming the driver spellings, rather than being ignored. Inclusions, exclusions, and projection operators are all caught. The message repeats the projection as written, exclusions included.
- A second argument that is a real options bag runs untouched, and a key that is both a projection field and a driver option is read as the option: `find({}, { limit: 1 })` limits the query.
- The shell's database helpers are available on top of the driver: `getCollection`, `getSiblingDB`, `getCollectionNames`, `getCollectionInfos`, `runCommand`, `adminCommand`, `version` and `getName`. They return promises, so they are awaited rather than read directly as the shell reads them.
- `getCollectionNames` answers bare collection names and `getCollectionInfos` the full info documents; `version` answers the server's version string; `getCollection` behaves exactly as `db.collection`.
- A database reached with `getSiblingDB` is a full database object — the shorthand, the helpers and the guards all work on it — and it carries the connection's write protection in its own right; it is not a way around the protection on the database the tab is using. Work it starts is part of the same run, so the result cap and the plan statistics answer for the whole query.
- A database-level aggregation — `db.aggregate([...])` — is supported, and is subject to the same write protection and result handling as a collection's.
- A query that is a single expression returns its value automatically, including when it ends in a comment or a semicolon, and including when the expression spans several lines. A promise it produces is awaited on the query's behalf.
- A script of several statements runs all of them, in order. It returns the value of an explicit result statement; without one it produces no result value.
- Incomplete code is refused as a syntax error rather than completed: `db.collection('orders').deleteMany(` fails and deletes nothing.
- A query consisting only of comments runs, does nothing, and reports no error.
- A query is not reported finished until the database operations it started have finished, whether or not the script waited for them itself.
- The query environment exposes:
  - MongoDB BSON constructors and the id shorthand. The numeric constructors produce BSON values, so a document written through them keeps its types and its precision; a value the requested type cannot hold is rejected rather than silently truncated.
  - Extended JSON serialization helpers.
  - Print and JSON-print helpers.
  - Timer scheduling and cancellation, and a sleep helper, plus URL, encoding, cryptography, fetch, and cancellation APIs. Timers a query leaves running are cleared when it ends.
  - Faker, Luxon, Day.js, Lodash, Lodash FP, and Zod.
- The BSON constructors work with and without `new`, as they do in the shell. In a script, `instanceof` with a shell constructor such as `ObjectId`, `UUID` or `NumberLong` is true for a value of that type, as in the MongoDB shell.
- A function in `$where`, `$function`, `$accumulator` or a `mapReduce` command is sent to the server as its source text, also in a raw command run with `db.command`, `db.runCommand`, `db.adminCommand` or `db.admin().command`. A function with no source the server can run, such as a built-in, stops the query with an error.
- `fetch` is withdrawn from a query an AI assistant runs unreviewed and from a run on open, and available to one the user runs; the refusal says so rather than reporting an undefined name. The query environment is not a security boundary: code in a query can reach the app's own process and the network through the functions the environment holds, so a query can do what the app can ([the security model](docs/security-model.md#the-mongodb-script-context)).
- Console, `print` and `printjson` output appears with the query result, in a "Console output" panel that counts its entries and issues. The panel opens by itself when an entry is a warning or an error, and warnings and errors are emphasized. The output goes to that panel only: the app does not write it to its own log.
- Log, warning, error, info and debug levels are all captured, each with the time it was written. Objects are expanded rather than printed as `[object Object]`, and a value that refers back to itself is marked as circular rather than failing the query.
- Console output is capped at 500 entries per execution, and the cap itself is reported as a final warning entry.
- Output captured before a query failed is kept and shown with the error.
- The current query's cancellation signal is available to asynchronous user code.

### 3.4 Execution controls

- Users can run, explain, and stop a query.
- With code selected in the editor, Run takes the selection and says "Run selection". A selection of only blanks and comments turns Run off. So do several selections, as a multi-cursor or a column selection makes, and Run's tooltip says to select one range.
- Run becomes Stop the moment execution starts, before the server has confirmed anything, and returns to Run when the query settles. Stop does nothing when nothing is running.
- Cancellation remains available while a connection is being established and after execution begins.
- Running queries show elapsed time.
- A query that exceeds the connection's configured timeout is stopped, and stopping a query — by timeout or by hand — also ends the operation on the server. A bulk write built with `initializeOrderedBulkOp` or `initializeUnorderedBulkOp` stops the same way, and the query is not reported finished while its `execute()` is in flight. A raw command run with `db.command`, `db.runCommand`, `db.adminCommand` or `db.admin().command` is not reported finished while it is in flight either. The `db.admin()` helpers `ping`, `buildInfo`, `serverInfo`, `serverStatus`, `replSetGetStatus`, `listDatabases` and `removeUser` stop the same way. A call the driver cannot stop, such as `db.admin().validateCollection`, is let go at a stop: the query ends at once, and the server may finish that call. A script runs in a worker of its own, so Stop and the timeout end it at any point, even in a loop or in the `map` of a cursor it returned, and the app keeps answering meanwhile. A stopped query also closes the cursors it left open on the server. The timeout does not cut a connect short: a query on a server that refuses the connection or cannot be reached says so, not that the query timed out.
- A stopped query is recorded as cancelled rather than as an error. Stop ends a query only when it interrupts it: a Stop that lands after the query's work is done keeps its result.
- A MongoDB query stopped after it sent a write is recorded as Unknown outcome, and shows Unknown outcome in its result panel. Its text says some changes may be saved and to check the database before running it again. So is a write whose connection closed before the server answered.
- A query that sent a write stays a success when its result or its Operation Logs entry cannot be saved, so it does not invite a second run. If a query's result cannot be saved, the tab stops showing it as running and says what the query did.
- Closing a tab cancels the query, preview, or explain still running for it.
- Running a query again on a tab that is still running one stops the older run, and only the newest run's result is shown. The older run is recorded as cancelled. The Stop button and the tab strip's spinner follow the newest run, so the spinner stops only when the tab's own run ends.
- Once a MongoDB script has sent a write, Run on its tab is refused with "A write still runs on this tab. Wait until it ends.", as for a SQL write, and the script runs to its end.
- The toolbar's Run, the keyboard shortcut and the tab strip's Run all do the same thing: they wait for the save, ask the write-protection confirmation when it applies, and run the text in the editor. If the sidecar's reply is lost, Monghoul waits for the run to finish and does not send it again.
- Activating a query tab opens its connection in the background, so the first query does not also pay for connecting. Reopening a saved workspace connects to nothing, a connection whose password has not been entered this session is left alone, and a failure here is silent — the next query reports it in the usual way.
- Result timing distinguishes query, connection, server, and total duration when available.
- The connection's result cap applies to a query that does not limit itself (§5.4). Execution-plan statistics are collected for a read that returns a cursor (§5.5).
- An explain run does not modify the editor contents. It writes the plan into the result panel in place of the previous rows, shows a spinner on the button while it runs, and reports a failure as an error in the panel or as a message, leaving the previous result alone.
- Tabs expose connection, database, and replica-set read-preference selectors. The read-preference selector appears only on a connection that reports a replica set, and offers primary, primary-preferred, secondary, secondary-preferred, and nearest.
- Changing connections retains the selected database only when the new connection contains a database with the same name.
- A selector change applies immediately and leaves every control usable while it is being saved. A query started in that moment runs against the new target, not the previous one.
- Selectors are disabled while a query is running. The connection and database lists become searchable once they hold more than five entries, and the database list is empty and disabled until a connection is chosen.
- Choosing the empty read preference clears it back to the connection's default.
- A query cannot run until a connection and a database are selected, and cannot be run from an empty editor. Explain is unavailable under the same conditions, and while a query or another explain is already running.
- Running a query whose text contains destructive operations on a write-protected connection asks for confirmation first. The dialog opens with a labelled strip naming the connection, the database, the collection and the operations it found, and every identifier in the question below it is marked; declining runs nothing. Confirming carries the approval through to the server for that run only, and only for the code the dialog showed: if the stored code changed after the confirmation, the run is refused rather than run unconfirmed. The check reads what is in the editor at that moment, not the last saved version, and it applies whether the query was started from the toolbar, from the keyboard, from the tab strip or from Load more. The dialog opens after the save of the query finished, so it shows the text that runs. A write the query's text never spelled is still refused when it runs (§1.4).
- Timeout, result cap and auto-explain belong to the connection (§1.1), so a query uses whichever connection the tab currently targets.
- A tab opened by the user can be run automatically on open when its connection has that setting enabled and the tab has code. It runs at most once. Tabs restored at startup, tabs brought back from the closed list, tabs an AI client created, favorites an AI client saved, and the helper tabs the result viewer generates for editing, inserting, filtering and deleting are never auto-run, so a generated delete cannot run itself.
- An automatic run on open only reads. Every target counts as protected for it, whatever the connection's setting, so it stops before any command that can change data, including one the code catches, and the tab says "Auto-run stopped before a command that can change data. Press Run to run the query." It also stops, with the same message, for a read command write protection does not list (listing databases or the replica set status, for example) and when the query's text names a write method anywhere, even inside a string or a comment. Network access is not available to it. The tab shows a Run button beside that message, and pressing it runs the same query as usual, with the write-protection confirmation when it applies.
- Explain, the target selectors, the date helper, the aggregation-builder toggle and the favorites controls can each be hidden from the interface. As the toolbar narrows, button labels drop first, then the date helper, then the selectors; Run and Stop are never hidden.
- Queries can be saved to, synchronized with, or removed from favorites from the toolbar. Saving reports success and clicking twice while the first save is in flight saves once; a query that is empty or only whitespace is refused with a message.
- Once a tab has a favorite, the save control is replaced by update and remove controls, each reporting its own outcome and disabled while its own write is in flight. The save-or-update shortcut does whichever of the two the tab is in a position for.

### 3.5 Date helper

- The date helper builds a date expression and copies it to the clipboard, as either a `new Date` or an `ISODate` call.
- It supports single dates and ranges, presets evaluated in the selected time zone, independently selectable range endpoints, direct year entry, named time zones, and UTC offsets.
- It opens in range mode, formats as `new Date`, and starts in UTC.
- A range with both endpoints produces a `{ $gte, $lte }` document; a range with only a start produces a single date expression.
- Single-date presets are Now, Today, Yesterday, Start of week, Start of month, End of month, and Start of year. Range presets are Today, Yesterday, This week, Last week, This month, Last month, This quarter, Last quarter, Last 7, 30 and 90 days, and This year.
- The week starts on Monday. A preset that ends today ends at 23:59:59.999, End of month is the month's real last day at 23:59:59.999, and Last week is the seven whole days before this one.
- The time zone list offers UTC, the machine's local zone, whole UTC offsets, and named cities with their current offsets shown.
- Times can be set from shortcuts for the current moment, midnight, a whole day, and now as a range end.
- Hours, minutes and seconds are set with spinners that respond to the arrow keys, the mouse wheel and typed digits. A second digit that cannot fit clamps to the highest valid value, a completed segment advances to the next, Enter commits, and Escape discards a half-typed digit rather than committing it.
- Range mode shows two calendars that navigate independently. Each marks the other end's date and the days between them, including when the end is earlier than the start.
- Time-of-day controls are unavailable until their date is chosen; the output format and time zone stay available regardless. Until a date is chosen the output panel says so instead of showing an expression.
- The output panel colours the expression by type, using the same key, string and date colours the result views use. Under it a line reads the same instant back in the selected time zone, and a range adds how long it lasts.
- Copying confirms on the button for a moment and with a message; copying again restarts that confirmation rather than cutting it short, and closing the helper cancels it. A clipboard failure is reported and the button does not report success.
- Picking a date or changing a year clears the active preset; the calendar follows the date that was chosen.
- The popover closes on Escape and on a click outside it, and the click that opened it cannot close it.
- Narrowing the toolbar far enough to hide the date helper discards its state; widening the toolbar brings it back at its defaults.

---

## 4. Aggregation builder

- Users can construct aggregation pipelines visually or as code and switch between the two representations. A query tab is in one mode or the other. The toolbar's Builder button opens the builder and is lit while it is open, and a second click returns to the code editor. It is the only way between the two modes.
- The builder's toolbar control can be hidden through the interface's feature-visibility settings.
- Switching from the builder to the code editor writes the builder's last edit, formats the generated pipeline, and only then shows the code editor; a pipeline the formatter cannot parse is handed over unchanged. Switching back to the builder while the formatter runs keeps the builder.
- Opening the builder on an existing tab never rewrites that tab's query on its own. The builder seeds itself, in order, from the tab's stored pipeline, from an aggregation call it can read in the code, from a `find()` chain it can read as stages, from just the collection name when it can read only that, and otherwise from the tab's last result collection or the first analyzed collection. Until the first edit the tab's code is left byte for byte as it was.
  - The stored pipeline is used only while it still produces the tab's code, whitespace and quote style aside. It holds what code cannot: disabled stages, collapsed state and stage identity. When the pipeline was changed in the code editor since, the builder seeds from the code instead.
  - Leaving the builder writes any change not yet synchronized into the tab's code and stored pipeline first, so an edit made just before the switch is kept.
- The builder offers the MongoDB aggregation-stage catalog in searchable categories: Filter & Sort, Transform, Group & Aggregate, Join & Combine, Output, and Other. Each stage carries a one-line description. The stage picker groups the stages under their category names.
- The catalog holds every stage that runs on a collection. The stages that only run on a database are absent, because the builder always builds a collection pipeline; they remain available in the code editor.
- Stages that require a newer server version are identified in the stage picker and cannot be chosen there: the row is disabled, carries the minimum version, and says which version it needs. The check applies only when the server's version is known — when it is not, nothing is gated — and raw code remains unrestricted. The same check applies to a stage's operator list, where an unsupported operator is listed with the version it needs and cannot be chosen, and to the quick starts, which say which of their stages needs which version and cannot be applied.
- New stages start with useful templates, and common multi-stage pipelines are available as quick starts. The empty builder lists them with the stages each one adds. The quick starts are Filter & Sort, Group & Count, Join Collections, Top N per Group, Time Series, Distinct Values, Reshape & Clean, and Multi-Facet Report; applying one replaces the whole pipeline and can be undone.
- The pipeline is an outline: one surface with one row per stage. A row shows the stage's number, its operator, its body on one line (or the operator's description while open), its state, and its controls. A collapsed row is one line, so a long pipeline fits on one screen.
  - The state is one word or number on the row: Skipped, Syntax error, Empty, Wrong type, Running, Out of date, Failed, or what the last preview returned, with "capped" when the output was cut short: by the output cap, or by the limit on how many documents a preview reads.
  - Run to here, Skip and the fold stay on the row. Insert Stage Above, Insert Stage Below, Duplicate, Move Up, Move Down and Remove are in the row's stage menu.
- Stages can be inserted anywhere, reordered, duplicated, enabled, disabled, collapsed, expanded, changed, or removed.
- A syntax error in a stage names its line and column.
  - A stage can be added from the empty state, from the Add Stage row at the end of the list, or from a stage's own menu, which inserts it above or below that stage.
  - The stage picker filters on operator name and description as the user types, says when nothing matches, and always opens with an empty filter.
  - The stage picker works from the keyboard: the arrow keys move through the stages that can be added, Enter adds the highlighted one (the first match by default), and Escape closes it. Closing returns focus to the button that opened it.
  - The stage picker opens on the side of its button with more room, and its width and height stay inside the window, down to a 280px window.
  - Stages can be reordered by dragging their handle or by the Move Up and Move Down items of a stage's menu, and the drag handle is reachable and operable from the keyboard.
  - Removing a stage and clearing the pipeline take effect immediately; both can be undone.
  - Changing a stage's operator keeps a body the user wrote and substitutes the new stage's template only when the body is still the previous stage's untouched template.
- Every stage in the pipeline can be expanded, collapsed, or cleared in one action from the header's pipeline menu, and one item there includes or skips all of them depending on which state they are in.
- The header says how many stages the pipeline has, or how many are enabled and skipped once one is skipped.
- The preview settings, the output cap and automatic refresh, sit behind one header button whose label states both.
- A disabled stage is excluded from the generated code, from previews, and from the pipeline's stage count, and its row says Skipped with its text still readable.
- Users can run the pipeline through any selected stage. Only the enabled stages up to and including that one are run.
- Only one preview runs at a time; while one is running, every stage's run control is unavailable.
- A stage's preview can also be run from the keyboard while editing that stage's body.
- Stage editors provide schema-, type-, index-, variable-, and pipeline-aware autocomplete, including the index awareness the main query editor does not have. Each stage is offered the fields its predecessors produce; until that analysis is ready, or if it cannot be loaded, every stage is offered the base collection's fields.
- A collapsed stage shows its own body on one line, so a folded pipeline can be read without expanding it. An empty body shows the stage's description instead, and a `$facet` shows its branch names and how many stages each has.
- A `$facet` or a `$lookup` with a `pipeline` offers Edit in Code Editor in its stage menu, which switches the tab to the code editor the same way the toolbar's switch does, with the cursor at that stage near the top of the editor.
- Syntax errors are identified before execution, and are reported on the stage: in full under an open stage, and as Syntax error on a collapsed row, with the full message on hover.
  - A body with no value says Empty, and a value of the wrong kind for its operator says Wrong type and names the kind it takes: `$limit: {}` says that `$limit` takes a number. `$limit` takes a whole number above 0 and `$skip` one of 0 or more. A value that only running can tell, such as a variable or a call, is not judged.
- A form-based lookup helper synchronizes collection, local field, foreign field, and output field with the stage code. It appears only on a lookup stage while that stage is expanded, offers the database's collections and the relevant collection's field paths as choices, falls back to free text where no analyzed fields exist, and names the output field after the chosen collection until the user names it themselves.
  - It reads the stage without running it and edits only the value it changes, so `let`, `pipeline`, comments and formatting stay as written. A stage with keys the form does not show says which ones it keeps.
  - When the stage body is not a plain object, the form is off and says why, and it never rewrites the body.
- The builder has no explain control of its own. The toolbar's Explain runs the tab's code without changing it, which in builder mode is the pipeline as last synchronized — so it explains the tab's original query until the pipeline has been edited at least once.
- The generated pipeline code can be shown beside the visual pipeline, from the header's Code Panel toggle, and copied without leaving the builder. The panel is a column beside the stages that can be resized by dragging its edge, and the width is kept for every builder and across restarts. In a builder too narrow for two columns it takes the stages' place, with a way back. Copying reports success or failure.
- Below 550px the header drops its control labels and the stage count and narrows the collection field. A stage list narrower than 550px, beside the code panel for example, drops the stage descriptions and the Run to here label.
- The collection the pipeline runs on is chosen from the analyzed collections, or typed when none are analyzed. A name that is not among them is kept rather than dropped.
- Stage previews:
  - Show intermediate results under an open stage. A collapsed stage shows what its last preview returned in its row, so Collapse all folds the previews too.
  - Report the document count and the round-trip time, and say so plainly when a stage returned nothing. When the output was cut short, by the output cap or by the limit on how many documents a preview reads, the count says so, because it is then a floor rather than a total.
  - Render the first 10 documents as an expandable tree and say how many of the total are shown.
  - Offer Open in new tab beside the documents, which opens the pipeline down to that stage in a new query tab next to the builder's, on the same connection, database and collection, with the pipeline's options such as allowDiskUse. The tab is named after the last enabled stage in it, and it does not run until Run is pressed. A pipeline that holds an enabled $out or $merge stage up to that point does not open.
  - Can automatically refresh after edits. Automatic refresh is off by default, waits for a pause in typing, and is driven by body edits — a structural change clears the affected previews without recomputing them. It never runs a preview that includes an enabled merge or output stage, and turning it off cancels a refresh already waiting.
  - Use an optional safety limit of 20 documents, on by default, which appends a limit stage unless the pipeline already ends in a limit, count, merge, or output stage. Turning it off does not lift every bound: a preview reads at most 1,000 documents, and 200 when the limit is on but its stage was not appended.
  - Run as cancellable operations listed in the current-operations panel, and are cancelled when their tab is closed. While a stage's preview runs, Stop takes the place of Run to here on its row.
  - Keep the last answer on screen while they run again, marked Running again, so the documents opened in it stay open. A stage with no answer yet shows a spinner.
  - Are discarded from the point a pipeline edit changed downward, and kept above it, so a card never presents an earlier pipeline's result as current. Collapsing or expanding a stage discards nothing.
  - Stay on screen after an edit to their own stage's body, marked out of date with the key that runs them again. Typing the previous body back makes the preview current again.
  - Are all discarded when the collection, database or connection changes. A preview that finishes after the pipeline above its stage changed is discarded rather than shown.
  - Say which earlier stage a failure is about when the message names exactly one stage operator and only one enabled stage above uses it.
  - Report a failure by its root cause rather than the server's wrapper chain, with the full original message available and copyable, guidance for the cases that have a known remedy (an unknown stage name, including the closest match; an unknown expression; a `$`-prefixed field name; more than one operator in a body; a memory, timeout, or permission failure; a name the sandbox does not provide), and a preview the user cancelled reported as cancelled rather than as an error.
- Merge and output stages are visibly marked as destructive and honor connection write protection.
  - Such a stage carries an explanation that a write happens only when the full pipeline runs, and that a preview is safe unless it includes that stage.
  - A pipeline that writes into a write-protected target is marked as protected in the builder's header and on the stage, and previewing it requires the same explicit confirmation a destructive query does. Cancelling the confirmation runs nothing.
- Stage search is in the header's pipeline menu when a pipeline has at least four stages, where direct visual scanning becomes less practical. Pipelines with one to three stages remain directly editable but do not offer it.
- Stage search matches a stage's operator, its description, and its body, reports how many of the pipeline's stages match, and marks the matches while the rest stay as they are, so a filtered pipeline stays readable and editable in place. Clearing the search closes it.
- Structural pipeline edits support undo and redo with up to 50 history entries, from the toolbar or the keyboard. Adding, inserting, removing, duplicating, moving, enabling, disabling, clearing and applying a template are undoable; typing in a stage body, collapsing a stage, and changing the collection are not.
  - The keys are Ctrl+Z (⌘Z) to undo, and Ctrl+Shift+Z (⌘⇧Z) or Ctrl+Y to redo. In a text field or a stage editor the keys undo that field's typing, not the pipeline.
- Visual and code modes round-trip compatible pipeline definitions. The builder owns the collection name and the pipeline array, and keeps the rest of the code as it was typed: statements before the call, an options argument such as `{ allowDiskUse: true }`, and a chain or statements after the call such as `.toArray()`.
  - A comment between two stages is carried in a stage body. A comment on the line after a stage ends that stage's body; any other comment starts the next stage's body, and the generated code writes it back above that stage. A comment after the last stage ends the last body. A body that ends in a line comment still generates valid code.
  - When the code is not a pipeline the builder can hold whole, the builder shows a notice that names the code its first edit will replace, with a button back to the code editor. Examples are a `find()` the builder cannot read as stages, an aggregation on a database, a pipeline held in a variable, an array that holds only comments, and an array member that is not a single-operator stage.
  - A `find()` chain opens as the stages it equals, with no notice, so a collection tab's own query opens in the builder as `$sort` and `$limit`. The stages follow the order a cursor applies its parts in: `$match`, `$sort`, `$skip`, `$limit`, then `$project`. An empty filter, projection or sort writes no stage, and neither does `limit(0)`. A chain is read only when its result cannot change: its arguments are object literals and whole numbers, its methods are `project`, `sort`, `skip` and `limit` with an optional `toArray()` at the end, its filter has no `$where` or `$near`, and its projection and sort have no `$` operator. The first edit writes the tab's code as the `aggregate()` call; until then it stays the `find()`.
- Pipeline structure, enabled state, collapsed state, collection, and editor mode persist with the tab. Previews, undo history, the stage filter, whether the code panel is open, the automatic-refresh choice and the safety-limit choice are per-session and are discarded when the tab leaves builder mode.

---

## 5. Query results and document work

### 5.1 Result views

- Results can be displayed as Tree, Table, JSON, Result, Explain, or Chart views.
- Which views are offered follows the shape of the result:
  - A list of documents or of objects offers Table, Tree, JSON, and Chart.
  - A single document or object offers Tree and JSON.
  - A list of primitive values offers JSON only.
  - A write outcome, a count, or a single value offers Result and JSON.
  - An explain result offers Explain and JSON.
- The Result view presents a write outcome or a single value as a labelled card of copyable metrics.
  - A delete, update, insert-one, or insert-many outcome is a card naming the operation, whether the server acknowledged it, and its counts; an inserted identifier can be copied from the card.
  - A count is presented as a single large number.
  - Any other single value is presented with its BSON type name above it, truncated when long.
- The JSON view shows the current page of the result as read-only indented JSON.
- The chosen view persists per tab and can be saved in favorites.
- Tree or Table can be selected as the default for new queries, with an option to restore automatic selection. The choice is made by right-clicking either of those two view buttons, and the menu says which one is already the default. Reset to auto-detect shows disabled while no default is set.
- The view switcher appears only when the result supports more than one view. On a narrow panel it collapses to a dropdown.
- Switching away from a view and back resets that view's own state — sort, column widths, expanded rows, tree expansion. A chart's configuration is kept, because it is stored with the tab.
- A new result returns the panel to the first page and re-picks the view. An inline edit or a delete does not. A failed query leaves the chosen view and everything in it untouched, so a chart draft or a resized column survives to the next successful run.
- The panel states its condition in place of a view: a spinner with a running elapsed-seconds count while the query executes, `Run a query to see results` before anything has run, an inline Query Error panel that scrolls inside the panel when a run fails, and `No documents found` — under a header still showing the timing and scan badge — when a query matches nothing.
- The editor/result split can be resized and persists per tab.
- Results can fill the tab or the entire application window; Escape exits fullscreen. Escape is ignored while a text field is focused or a value is being edited.
- Result fullscreen state persists per tab.
- The panel adapts to its own size: dragged down to a sliver it shows only the result count, and below roughly a hundred pixels tall it drops the pagination bar. A narrow panel hides the page-size control and shows Export as an icon, with its name in the tooltip. Window fullscreen restores the full layout regardless.
- A collapsible, resizable preview drawer follows the focused Tree or Table document and can open that document for editing.
  - The drawer shows the focused document as read-only, foldable, word-wrapped JSON, headed by its position in the result.
  - Its Edit button is unavailable, and says why, for a document with no usable identifier.
  - It is available on the Tree and Table views only, can be at least 200 pixels wide, resizes by drag or with the arrow keys on its divider, and its width and open state persist per tab.
  - With no row focused it says so rather than showing an empty pane.
- A focused Tree or Table document can be opened for editing with Ctrl/Cmd+E.
- The result views carry five rebindable shortcuts, which act on whichever view has focus so a split layout behaves: Ctrl/Cmd+F opens search, Ctrl/Cmd+C copies the focused cell or the selection, Ctrl/Cmd+A selects every row on the page, Ctrl/Cmd+E opens the focused document for editing, and Ctrl/Cmd+I toggles the preview drawer.
- The browser's own find bar is suppressed over a result, because it would search only the rows currently drawn.

### 5.2 Tree view

- Documents, objects, and arrays can be expanded and collapsed.
- The first three documents of a page are expanded on arrival; changing page or page size re-applies that.
- A document row is labelled by its position in the result and carries a one-line preview of its fields.
- Values display MongoDB-aware type badges and readable previews. Dates follow the application's date display setting and carry a relative-time suffix beside the absolute value.
- Document headers can remain visible while scrolling within an expanded document, and that behavior can be turned off. Up to five levels of nesting stack at the top at once. The setting applies to the whole application, not to one tab, and is on by default.
- Clicking a pinned header collapses the document or field it names and brings that row back into view.
- Expanding or collapsing anything keeps the focused row focused — and the preview drawer keeps showing its document — because the row is followed to its new position rather than dropped.
- The whole result can be expanded or collapsed in one action.
- Search matches keys and values, highlights individual matches, and navigates across every client-side page in the currently loaded result set.
- Search is a case-insensitive substring match over keys and leaf values as they are displayed. Non-matching documents are dimmed and held collapsed rather than removed, and subtrees containing a match open automatically. The counter reports the matching fields of the page, or `No matches`. When the page has none and other pages hold matching documents, it says how many ("4 elsewhere", with the full words in its tooltip) and the arrows step to them; when the page has matches, the counter's tooltip names the other pages' documents. The count comes from the search index: until the index is built, a page with no match says "Searching…".
- Enter moves to the next match and Shift+Enter to the previous; Escape closes the find bar and clears the term.
- Result search does not issue a server-side search or load documents beyond the current result cap. Crossing a page boundary changes the visible client-side page to the next loaded match.
- Changing the page by hand clears the search term and closes the find bar; a page change made by search navigation keeps both.
- Key/value column widths are resizable and persistent. The divider is also a keyboard control, and the type column is dropped on a narrow panel.
- Keyboard navigation supports focus, expansion, selection, search, copy, edit, and preview. Up and Down move the focused row, Right expands it, Left collapses it, Enter toggles it, Shift with Up or Down extends the selection, and Escape clears the selection before it exits fullscreen.
- Multi-selection supports individual, range, and page-wide selection. A plain click expands or collapses, so only Ctrl/Cmd+click and Shift+click select; while anything is selected a checkbox gutter appears on the document rows.
- Double-clicking a value that is not an object or array opens it for inline editing.
- With Stage edits on (§5.6), a field that holds a staged change is tinted, and each row of a document marked for deletion is struck through.
- Context actions include copy, select, edit, delete, and inline value editing as applicable.

### 5.3 Table view

- Columns are the fields seen in the documents on the pages visited so far, with `_id` first and the rest alphabetical; a field that first appears on a later page joins the table when that page is shown.
- Columns can be sorted, resized, auto-fitted, reordered, and pinned.
- Sorting orders the documents on the current page. Clicking a header cycles ascending, descending, unsorted; missing values sort last in both directions.
- A column is auto-fitted by double-clicking its right edge or from the header menu. The width fits the widest cell as rendered — including object and array previews, a date's relative suffix, and the mono type face those are drawn in — and the header label with room for its pin and sort icons. Auto-fit never exceeds 600 pixels, and no column can be dragged below 60.
- Reordering is confined to its own group: a pinned column can only be moved among pinned columns, and an unpinned one among unpinned.
- The header context menu offers Copy Column Name, Pin Column / Unpin Column, Fit Column Width, and, under "Loaded rows", Sort Ascending, Sort Descending and Clear Sort. The sort rows order the documents on the current page, as a header click does. The direction the column is sorted by already, and Clear Sort on a column that is not sorted, show unavailable with the reason.
- A right-click on the table's empty area, below the rows or right of the columns, opens the result's menu. Its Export Loaded Results opens the export menu on the loaded results.
- Column order, width, sort, and pin state persist per tab and in favorites.
- Rows and cells support keyboard navigation, focus, copy, search, edit, and multi-selection. Arrow keys and Tab move the focused cell, Home and End jump to the first and last column, Ctrl/Cmd with them also jumps to the first or last row, Enter edits a simple value or expands a complex one, Space expands, Shift with the vertical arrows extends the selection, and Escape drops focus and the selection.
- Clicking a row selects it; Ctrl/Cmd+click toggles one row and Shift+click extends from the last one clicked.
- The row-number gutter doubles as the search toggle.
- A search term marks its matches inside the value as it is normally displayed: previews, date formats, quoting and type colours are unchanged by searching, and a match inside an object or array preview is marked too. A cell whose match is not visible in the displayed form is still marked as the matching cell.
- Search highlights matching cells and nested values and navigates across every client-side page in the currently loaded result set. Non-matching rows are dimmed rather than removed, and the counter reports matching rows.
- Table search does not issue a server-side search or load documents beyond the current result cap. Crossing a page boundary changes the visible client-side page to the next loaded match.
- Changing the page by hand, or sorting, clears the search term and closes the find bar; a page change made by search navigation keeps both. Sorting or changing page also closes any expanded cells.
- Objects and arrays provide previews and expandable nested viewers. Hovering such a cell for a moment opens a read-only preview popover, which closes on scroll or when the row is expanded.
- Expanded nested viewers open at a height taken from what the document will actually draw — the rows the tree opens by default, at the density the panel is drawn at — and never take more than 60% of the result area, so the row they were opened from stays on screen. They support resize, breadcrumbs, copy actions, and primitive value editing; a dragged height overrides the automatic one until the panel is closed.
- A nested viewer's breadcrumb trail follows the pointer, it shows 50 children of a level at a time behind a "Show more" control, and it offers the same field and document actions as the grid itself.
- A focused cell or row exposes context-appropriate document and field actions.
- **Following a reference.** On a database the Database Map has scanned (§9.6), a column the map has Verified or Confirmed as a reference names its target in the header ("customerId → customers"). A Likely reference links too when it is the only candidate for its field: no rival in its evidence and no other reference from the same field, Possible ones included. Any other Likely reference gets no link, and an assistant's reference still needs a person's Confirm.
  - **An unconfirmed link.** The link of a Likely reference has a dashed border, and its header mark a dashed underline. Its tooltip says "Likely reference to customers. Not confirmed." Its context menu offers Show Referenced Document, Confirm Reference to the collection, and Not a Reference. Its peek has one line under the header, "Likely reference. Not confirmed.", with Confirm and Not a reference. After Confirm the line goes and the peek stays open.
  - Not a Reference sets the same verdict as Dismiss in the Database Map. The link goes, a peek of it closes, and a message says that the Database Map lists the reference under Dismissed, with Undo.
  - The row under the pointer, the selected rows and the row holding the focus show a link in each reference cell. The link is not drawn on the other rows.
  - The tree view links the same fields: a reference field's row shows the link after its value when the row is under the pointer or holds the focus, and an element of an array of references links too.
  - A table cell's expanded nested viewer links the same way, at any depth: `items[2].productId` links when the map calls `items.productId` a reference.
  - In every view the context menu of a reference value offers Show Referenced Document, which opens the peek where the menu opened.
  - Clicking the link shows the referenced document beside the value. The peek's header is one line: the target collection and the field it was found by (`customers by _id`), with a Close button; the whole reference and the value are in its tooltip. Its body shows the document as a tree: the first ten top-level fields in the result views' type colours, with Show all N fields for the rest, and each embedded document or array closed to a one-line preview until it is opened, 50 children at a time. While the read runs it shows a placeholder, a missing document says so, and an error says what the server answered with Retry. Its header, fields and messages can be selected and copied. The read is one `findOne` on the connection, with a 3-second server limit.
  - The peek's actions name the action only: Open document, a query tab on the target filtered by the value; Find references, one on the source collection filtered by the same value, whose tooltip names both collections; and Copy, which copies the document as JSON. Neither query runs until the user runs it.
  - **A peek inside a peek.** A value in the peeked document that the map calls a reference, at any depth, has the same link, always drawn. It opens the next peek beside the one it sits in, level with its top: to the right when it fits, else to the left. The first peek stays open, so a chain of references reads as a row (an order's customer, then the customer who referred them). A link in a lower peek replaces every peek above it, and each peek's actions act on that peek.
  - Ctrl/Cmd+click on a link, in a result or in a peek, opens the target in a new tab at once. Escape closes the top peek, a peek's Close closes it and every peek above it, and a click outside every peek or a window resize closes them all. The focus goes back to the link that opened the peek that closed, but not after a click outside.
- **Fixing a missing link from a result.** A result's context menu offers one fix for a field with no link, in the table, the tree and a nested viewer. The link appears as soon as the fix is saved, with no scan.
  - A field the scan found only as a Likely reference, with no link, offers Confirm Reference to the collection it names. It sets the same verdict as Confirm in the Database Map.
  - A field the map knows nothing about offers Add Relationship…, which opens the Database Map's Add Relationship dialog with the collection and the field filled in. It is offered on an ObjectId or a UUID, and on a string or a whole number under a field named like a reference (`customerId`, `customer_id`, `productIds`, `parentRef`). It is never offered on `_id`, or when the result names no collection.
  - It works on a database the map has never scanned. The dialog lists the collections the connection tree knows as well as the map's, and when exactly one collection fits the field's name (`customerId` and `customers`), it is filled in as the target.
  - After the save, a message says what the one check of its values found. It warns when no sampled value matched, and when no document has the field, which is what a field made up by an aggregation stage gives.
  - The fix can be hidden in the interface settings, under Right-click menus.

### 5.4 Result limits and pagination

- A connection has a configurable automatic result cap, defaulting to 1,000 documents. It is set in the connection's advanced settings as Result Auto-Cap, and accepts 1 to 1,000,000.
- An explicit query limit or outer aggregation limit takes precedence over the automatic cap, even when it is larger. For example, a query with limit 5,000 can return up to 5,000 documents when the connection cap is 1,000.
- What counts as an explicit limit is the limit the query actually applies. A limit written inside a comment or a string does not lift the cap. A limit passed in a find's options object counts the same as one written as a cursor call. Only the cursor the query returns counts: a limit on another cursor of the same script does not lift the cap, and a cursor that limits itself is still read to at most 100,000 documents.
- A skip does not count as a limit and does not lift the cap.
- Queries without an explicit limit remain subject to the automatic cap.
- Capped results are clearly identified: the result count is shown with a trailing plus, and a bar above the result states how many documents were loaded. Where that bar is not available, a `capped` marker is shown beside the count instead. An explain result is never marked as capped. Its count is the plan's own returned count, and an Explain run keeps nothing of the run before it in the header: no scan badge, count or connection time.
- Users can reload capped queries for 5,000, 10,000, or all results. A reload is a Run with a higher limit, so on a write-protected connection it asks the same confirmation as Run. Only the choices above the current cap are offered, except loading all results, which is always offered.
- Loading all results is bounded by a very large ceiling rather than being literally unbounded, and carries a hover warning that it may be slow for large collections.
- Pagination applies to the Tree, Table, and JSON views; the Result, Explain, and Chart views show the whole result and have no pagination bar.
- Pagination supports previous, next, and direct page navigation. There are no first and last buttons, and the whole navigation group is hidden when the result fits on one page.
- The current page can be typed into the page indicator; a page number outside the range is ignored and the indicator returns to where it was.
- Page sizes are offered as 10, 25, 50, 100, 200, 500, and 1,000 documents, and any size from 1 to 10,000 can be typed. A larger number becomes 10,000; a number below 1 is rejected and the previous size restored. Changing the page size returns to the first page. Page size persists per tab; the current page does not, and a new result returns to the first page.
- The total result count remains visible, alongside the range of documents the current page covers.

### 5.5 Explain and the plan view

- **One view for every engine.** Explain on a MongoDB tab, a PostgreSQL, ClickHouse or SQLite draft, and a typed explain or EXPLAIN, all show the plan in one view: a header, a readout, the findings, a table of the plan's steps, and a panel for the selected step. What only one engine has is described in that engine's part below. §21.15 points here for the SQL engines.
- **Automatic explain statistics (MongoDB).** They are collected by default and can be turned off per connection.
  - They are collected for a query written as a single expression that returns a cursor — a find or an aggregation — and reported with the result: the plan summary, the index used, documents and index keys examined, documents returned, and server-side duration. They are skipped for multi-statement code, for a value that is not a cursor, for code that already calls explain itself, and for anything that could be a write: a pipeline with an output or merge stage, also one where the stage name appears only inside a string. The statistics come from running the query a second time, so explaining never repeats a write. Collection is best-effort: when it fails, the statistics are absent and the result is untouched.
  - Result summaries show the result count, the query time, and a scan-type badge naming the index used where there is one. Hovering the scan badge details the plan: scan type, index name where present, documents scanned, index keys examined where non-zero, and documents returned. Hovering the timing splits it into connection time, query time, server-reported execution time, and the total. While the Explain view shows a plan, the summary draws no scan badge and no time of its own: the access line says the scan and the readout says the time, and the round trip stays in the timing popover on a clock mark.
  - Empty result sets still show timing and explain information.
- **The header** says the mode in a few quiet words beside "Plan", such as "Analyze with buffers, in a read-only transaction", "Ran with execution stats" or "Planned only, nothing ran", with the full sentence as its tooltip. A MongoDB plan at queryPlanner says "Execution statistics were not requested", because the planner can run each candidate for a short trial. The read-only words show only for a PostgreSQL read that Monghoul's Explain ran. The readout leads under it: the plan's totals as small labels and large values, Execution first, then the returned rows, each number one time, and Execution is the time the server ran the query. MongoDB measures whole milliseconds, so a run under one millisecond reads "<1 ms". A label's explanation shows on hover and on keyboard focus. In a plan under 480 pixels wide the readout is two columns of label and value, and Copy is an icon button named Copy. A `?` button beside Copy, named "How to read this plan", opens a legend as rows of a term and its meaning: each column the plan shows, with the column heading's own explanation, the share bar, "never ran" on a PostgreSQL plan, the three finding marks drawn as they show in the plan, and how to read the tree. A press or Enter opens and closes it, and Escape or a press outside closes it.
- **The plan table.** A plan shows as a table with one row for each step.
  - The columns are Step (the step with its table or collection, its index and its key detail), Self time with its unit, Total (the step with the steps under it, in a table of 900 pixels or more), Share (a bar and the percent), Rows, Est. rows and Loops; each engine adds its own columns. A step's finding mark sits in the Step cell beside its name (a good sign draws no mark in a row), and a sort that measured no input gives no in-memory sort finding. After the step's name the row shows its key detail in the secondary text colour, cut short and whole in the tooltip: a join's condition such as "o.customer_id = c.id", a sort's keys, a scan's or filter's condition such as "status = 'paid'", a group's keys, a MongoDB stage's main argument, a SQLite SEARCH's key columns or a ClickHouse step's keys; a group row has none. The short phrase of what a step does, such as "Builds a hash table for the join", is in the row's tooltip and the step panel's header. As the table narrows the columns drop in one order: Total, Est. rows, the key detail, the share bar (the percent stays), then Rows; at 260 pixels a row shows the step's name and its self time, and a relation, join word or key detail that would show under six characters drops (the tooltip keeps it). The column set does not change when the step panel opens. A faint guide for each level runs down the Step column. A share under 1%, a time that rounds to 0 and a count of 0 read in the secondary text colour. A column shows only when the plan has its numbers, and a narrower view drops the less needed columns first.
  - A step's own time is its time less the time of the steps under it. A bar's length is the amount. No step is set in a heavier weight for its share.
  - Colour in the plan has five roles, and the number, the bar's length, the mark or the word always stays beside it. Heat: the share bars, the group bars and the Time view's bars are filled in three levels, quiet, warm and a strong top level, all neutral greys of the theme's own ground and text with no hue; the plan view uses no red, because a red bar on a healthy plan read as an alarm. A step with 10% or more of the plan's own time (or cost when nothing ran) is warm, and one with half or more takes the top level, with its own time semibold. In every built-in theme warm stands 1.5:1 or more from quiet (2:1 in nine of eleven themes), the top level 3:1 or more from warm and from the ground with its words in the ground colour at 4.5:1 or more, and the words on each level read at 4.5:1 or more; the shares are picked for the theme on screen, a custom one too. Amber is the one alarm colour, and a finding takes it the same way in each place: the chip's mark, the verdict's triangle, the row's mark and the bar's mark, which sits on a small chip of the ground on a filled bar. Bad: the name of a scan or a step that wrote to disk, a read ratio, a row misestimate (stronger from 100 times) and a readout number take the warning tone only where a rule found that problem. Green is a compare's "better" and the check of a direct index read's chip only; a good sign's mark and the verdict's check are neutral. Names: the step panel's header draws the table or collection and the index in the result viewer's syntax colours. The rest, also the step names, stays neutral. A filter turns the colours off on the steps it dims, and each colour reads at 4.5:1 or more in every built-in theme, also on a selected row. The legend draws one row for each colour. A step that never ran says "never ran". A compact ratio beside a number says itself in words in its tooltip and in the step panel, such as "46,050 documents examined for each one returned" and "The planner expected 12 times more rows than came".
  - Four or more sibling steps of one kind on partitions of one table, such as `events_p01` to `events_p28`, show as one group row, "28 partitions of analytics.events", with their numbers summed. A busy partition stays its own row. A member with a finding, heat or the selection anywhere under it stays its own row. The group opens like a branch, and a filter that matches its members opens it; its step panel opens with a summary line under its head, such as "28 partitions · 0.17 ms · 0 rows", keeps only Est. rows and Loops in its numbers, lists the members that returned rows with their numbers, each one a link to its step, and holds the rest in a closed "With no rows" section. The Time view draws a group of thin bars as one bar, and opens it for a filter's match, the selection, a zoom or the Down arrow. A compare shows no groups.
  - A large plan opens with its quiet branches closed. A plan is read to 200 levels deep, and a plan deeper than that ends in one step that says how many steps it does not draw.
  - The arrow keys move between steps, Right opens a branch and Left closes it, Home and End go to the first and the last step, Enter opens the step's panel, Escape closes it, and `/` opens the filter. The filter has no row at rest: on a plan of 8 steps or more a search button beside `?` and Copy, named Filter steps, opens it too, and shows as on while a filter is set. Escape clears and closes it and gives the focus back, an empty filter closes when the focus leaves it, and a new plan closes it. Filter steps keeps each match and the steps above it. A match keeps full contrast, the steps above it show in the secondary text colour, and the rest show in a muted text colour with a lighter share bar and finding mark. Each stays readable, at 4.5:1 or more in Monghoul Light and Monghoul Dark. A filter that matches no step says "No steps match" with Clear filter.
  - With a compare on, each metric's heading holds Previous and then Current, and the share bar goes before the step names get less room. A step that is gone shows as a row in its old place, its name struck through with a small "gone" tag after it and its numbers under Previous only, a step the older plan lacks has a small "new" tag after its name, and a step whose numbers did not change shows in a quieter text colour.
  - The panel sits beside the table in a view of 1,100 pixels or more, under the selected row in a middle one, and in the table's place in a narrow one, with Back to plan, which keeps the selection and brings the row back into view. In a panel under 260 pixels wide each number row puts its label over its value, and a value never breaks inside a number.
  - An estimate against 0 rows says the two counts, such as "12 expected, 0 came", and no multiplier. A step under a Limit that stopped early says "stopped early" beside its estimate, because it ran only part of its rows, and the misestimate rule skips it for the same reason. The early stop goes down to the first step that reads all its input before it gives a row, such as a Sort, a Hash or an aggregate, and the steps under that one keep their estimates.
- **The step panel** shows, in order: a header row with the step's name, its finding mark and Close, and under it its table, alias and index and what the step does, which stays at the top while the panel scrolls; the step's findings, with their statements, Create index as the one primary action and the copies as secondary ones; two to four numbers as label and value rows, such as its own time with the share bar, the rows it read with the rows that passed its filter in words under the number, such as "2,154 passed the filter", and the estimate; its conditions; and closed sections for the rest, each a full-width row with a count: Planner numbers, Buffers and I/O, and the engine's own fields. A condition, an index bound and a command sit in one quiet code style with a copy button that shows on hover and on keyboard focus; a MongoDB condition prints in the shell's style, such as `{ status: { $eq: 'refunded' } }`, in the result viewer's JSON colours and over lines when it is long, and a SQL condition keeps the server's text. A count of 0 gets no row unless the step returned 0. A number that is only about right shows "~" before it, as the table and the bars do; a tooltip and a screen reader say "about". The panel says a fact one time: with a finding on the step it drops the step's general description, and it draws only the sentences of a finding that add a fact to its title. A condition longer than about four lines, such as long index bounds or a large `$in`, sits in a closed section named by its label. An index statement says beside it that it is a candidate to check on the user's data.
- **The Time view.** A Steps and Time switch in the plan's header draws the plan as an icicle: each step is a bar as wide as its time, or as the planner's cost when no step was timed, and the steps it reads from sit under it, each as wide as its share of the bar above it. A bar's own time is its filled part at the LEFT, and the steps under it follow to the right, so the label sits on the own time. A key of two fills, "Own time" (the top level's fill when a bar has it, else warm) and "Steps under it", stands above the axis at the right; the "?" legend's rows say the same at length. A line above the bars says only a width that is not the default, such as "Width is the planner's cost. The steps were not timed." for a run that timed no step, or a zoom's full width, and an axis under it marks three to five times, such as 0, 200 ms, 400 ms, 600 ms and 712 ms; under 360 pixels it keeps 0, the end and the middle mark. The own part of a bar is filled in the table's heat levels and the rest stays quiet, so the fill shows where the time went: the costliest step is the strongest bar. A step with a finding shows its amber mark before its name, on a small chip of the ground on a filled bar, and its tooltip says the finding; no bar has a coloured line on one edge. Two sibling bars of one name take their table's short name, such as "Bitmap Heap Scan events_p01". A chain of steps one step wide each with no own time, such as ClickHouse's Expression steps, folds into one bar, "3 steps", that opens on a click or Down; a folded group of partitions says "28 partitions" when it fits and always has a tooltip. A plan of eight steps or fewer draws taller bars.
  - A MongoDB aggregation's root is the whole pipeline, with its stages side by side by their own time and the `$cursor`'s plan under the `$cursor`. A sharded plan is one band for each shard on one scale, each band as wide as the shard's elapsed time with its stages inside it, the longest shard the full width, and a line names the merge part, which has no numbers; when a shard gives no elapsed time, the line says the widths are the stages' estimated times. Children whose times add up to more than their parent's, such as parallel workers, are scaled to fit inside it with the steps under them and say "about". A step that rounds to 0 ms over measured work, such as a Memoize over many loops, takes that work's width and says "about", and a step with no time is a thin mark at the end of its parent. A PostgreSQL CTE read by two scans or more sits under the scan that ran it, the one with the longest time, and the other readers say in their tooltip that they read the CTE's stored rows.
  - A bar's label always starts at the bar's start: its name, then its own time and its share when its own part is 10% of the plan or more or it has no step under it, and they fit; else its name and its share; else its name alone. A label never shows a time without its share and never cuts a word; on a top-level fill it stays inside the fill, by the same steps down to nothing, and on quiet and warm it may run onto the bar's own track but never past the bar's end. The tooltip, which a pointer and the keyboard both open, leads with the step and its numbers, such as "Hash Join · 0.02 ms own · 2.31 ms with the steps under it · 1%"; a MongoDB pipeline's root shows its total time; the tooltip and the step panel hold the rest. A step with a finding shows its mark at the bar's start. The selection, the step panel, the filter's three levels, the findings and the legend are the table's, and a step selected in one view is selected in the other.
  - Zoom to step (`z` or a double click) makes a bar the full width under its ancestors, with a path of buttons back up. The arrows move between parent, child and sibling, also back down a zoom's path, Home goes to the root and Enter opens the panel of the selected step, also one a finding's Show step chose. A bar's name for a screen reader holds the step's table, alias and index.
  - Escape, in the Steps or the Time view, in the step panel or in the filter, does one thing at a time: it zooms out, then closes the step panel, then closes the filter, and a window fullscreen stays until nothing of these is left. A closed filter or panel gives the focus back to the drawing that shows.
  - The Steps or Time choice, the selected step, its panel, the zoom and the filter stay when the result shows as JSON and back, and a new result starts with the same drawing and a fresh selection.
  - The switch shows only for a plan with time or cost, so not for SQLite, MongoDB at Query planner or a ClickHouse plan of granules only, and not while a compare is on, which is a table matter. The choice holds for the plans of the view until the view closes.
- **Copy** in the plan's header has Copy plan as text, Copy as Markdown and Copy raw. The Markdown holds the statement or the query, the readout, the tree and the findings. Copy raw is the server's own answer.
- **The access line** under the readout says how the plan reads each table or collection, in plan order: a chip in one form for every engine, method · table · index, such as "Index scan · shop.orders · _id_" or "Full scan · sales.orders"; the engine's word, such as IXSCAN, is in the chip's tooltip and accessible name and in the table. Only a read operator makes a chip: a write's target, an operator of no known class and a table name alone make none. A read joins its index steps through its own chain, such as MongoDB's FETCH over an OR of IXSCANs ("a_1 or b_1", "a_1 or 2 more") or PostgreSQL's Bitmap Heap Scan over its Bitmap Index Scan; two reads of one table in two subqueries, or a `$lookup` of its own collection, stay two. A `$lookup` names the index it used, SQLite's SEARCH reads through its index or its rowid while a SCAN is a full scan that names the index it reads whole, such as "Full scan · t · covering index t_x", and a ClickHouse read that left out granules is a "Pruned read" with the granules it read, such as "Pruned read · fixture.t · 130 of 1,952 granules", its indexes in the tooltip, or a "Full scan" when it left none out. The partitions of one table are one chip with their count and the index family, such as "Index scan · analytics.events · 30 partitions · events_kind_idx", and a click on it selects the costliest partition. A chip is the app's small secondary control in the text colour, with the table and the index in the identifier style, and only its mark carries the tone: a check in the success colour on every direct index read no warning names (a lookup is never green), the warning triangle in amber on a read a warning names, the note's mark on a read a rule noted, and no mark on a plain full scan. A chip's tip opens on hover and on keyboard focus. Its tooltip holds the finding's title, and a click selects the step and opens its panel. The reads of three tables show, then "+N more" shows the rest. Under 480 pixels the chips stand one under the other.
- **Findings** list above the plan, the warnings first and then by the share of the plan's time that the step holds. The line opens with a verdict: "1 problem" or "2 problems" for the warnings, semibold in the text colour after the amber triangle, and the warning first. With none, a plan with two measured steps or more names its most-time step first and ends on the answer, such as "Most time: Seq Scan on sales.orders o, 4.61 ms, 46%. No problem found.", and the name, in the text colour with a solid underline (never the theme's green), selects the step and opens its panel. A plan that ran nothing says "Plan only: nothing ran, so nothing is measured." (a MongoDB plan at queryPlanner: "Plan only: execution statistics were not requested."), then its most-cost step, or its first note, such as SQLite's full scan, on the same line. A time under the smallest unit shown reads "<0.01 ms", and a MongoDB estimate of 0 reads "<1 ms". The notes and good signs are counted in words, such as "2 notes and 1 good sign", on a button that opens them. The good sign that says the read's index ("The plan reads the index _id_") is not on the line again when a chip says it, and a note on the same step stays, the check mark is left out when a chip is green, and a warning whose read has the triangle on its chip keeps its own triangle before the sentence, so the block names an index one time and has one check. A good sign is neither a problem nor a note. The leading finding shows as one line with its mark, its title and Show step, which selects the step and opens its panel (a line whose step is open already has no Show step), and "N more" opens the rest. A finding states what the plan measured and names its step. The full text and any statement are in the step panel. A plan with no warning can show one good sign.
  - Some findings carry a statement or a command to copy. Its button says what it copies in a few words, such as Copy index (one label for SQL and MongoDB, with a tooltip that names the statement or the command) or Copy ANALYZE statement, and the sentence that says why the statement helps stands above the statement. Advice with nothing to copy is a line of text with no button. Monghoul runs none of them; on MongoDB, Create index opens the Create Index dialog with the keys, and the user creates the index there.
- **Plan history and compare.** A SQL tab and a MongoDB query tab keep their last five plans in memory until the tab closes. The plan header lists them and shows an older one in place of the latest. Compare puts the older plan's numbers beside each step of the shown plan, and marks the steps that are new and the steps that are gone. Current and Previous sit under the metric's name, and a plan with no measure has no Previous measure. When the table is too narrow for every column, a compare keeps the compared numbers: it drops the share first, then the estimate, then the Rows pair, and keeps the measure pair; a table under 300 pixels keeps the Current measure only, and the readout says the change. A step matches by its kind, table, alias and index. When two steps or more of one kind are left on either side, none of them matches, because the plans do not say which is which. A statement counts as changed when its text changes inside, and not at its ends. The verdict of a compare with no warning says the change of the plan's measure in words, such as "Execution 5.0× faster: 10.4 ms → 2.10 ms.", and the readout shows the two values and the arrow, or one value where it did not change; to or from 0 ms it says only "faster" or "slower", and a ratio over 999 reads "over 999×". Previous goes before Current, also in the step panel and in a copy, and the line names the read that replaced each gone read, one to one. A gone row takes no click and no selection.
- A result is an explain when it has a planner tree whose winning plan has a stage, an aggregation's stages (each one a `$` stage) with a field the server writes in its own type (`serverInfo` with a version, a `command` object or an `explainVersion` such as `'1'`), or shards whose values are explains beside a field the server writes. A document that only has a field such as `queryPlanner` or `executionStats` stays a document, and so does a saved pipeline such as `{ _id: 'a', stages: [{ $match: {} }] }`.
- If a plan cannot be read, the raw plan stays available: the JSON view sits beside Explain for every explain result, and a result the view cannot read says so and points at it.

#### MongoDB

- **Explain** is a split button: the main part runs the saved choice, and the arrow beside it opens the menu with the Mode: Query planner ("Chooses a plan. Does not run the query to completion."), Execution stats ("Runs the query to measure it.") and All plans ("Runs every candidate plan."). Execution stats is the default, and the choice is kept in the window for every MongoDB tab. Explain and the `query.explain` shortcut follow the collection named by the code being explained, not the last query run.
- A typed `.explain()` shows in the same view, with the verbosity it asked for. An explain of `count`, `distinct`, `update`, `delete` or `findAndModify` (`db.runCommand({ explain: … })`) shows its plan too. Its readout says what a count counted, and what a write matched and would modify, upsert or delete: the explain changed no document. The step panel lists the server's `nCounted`, `nMatched`, `nWouldModify`, `nWouldUpsert` and `nWouldDelete`.
- **The readout** has the time the server measured for the query (`executionTimeMillis`), the documents returned, the documents examined and the index keys examined. For an aggregation that runs stage by stage, Execution is the elapsed time of the executor of its first stage, which holds the stages that pull from it (checked on MongoDB 7.0 and 8.0, on both engines). The documents and keys examined add those of each collection a `$lookup`, `$graphLookup` or `$unionWith` reads. A count above 2^53 shows as approximate, such as "about 9.0e15". With Query planner the readout says that execution statistics were not requested, because the planner can run candidate plans for a short trial; it counts the steps and the rejected plans, and the table has no numbers.
- **The table** of a find is the winning plan, the output at the top. Its columns are the own time and share, Returned, Examined (the documents a stage read, with how many it read for each one it returned when that is more than one, such as ×7.4), and Keys. MongoDB gives no row estimate, so there is no estimate column. Each stage's time is the server's estimate, so each own time shows with a ~. A stage names its collection and its index, and its panel lists its filter, its index bounds and key, its sort, and the server's counters (works, advanced, seeks, the sort's memory limit and size, a spill).
- **An aggregation** shows its stages as the top rows in their order, with the `$cursor`'s winning plan under the `$cursor`. A stage's time on the server holds the stages before it, so each row shows the stage's own part, and the panel shows the time with the stages before it. A `$facet`'s branches and a `$lookup`'s or `$unionWith`'s pipeline open under their stage, without a time of their own. A `$unionWith`'s `$cursor` keeps its plan of the other collection, with what it examined. A pipeline the server runs whole in its plan (a `$group` or a `$lookup` pushed down on the slot-based engine) shows as that plan, with GROUP and EQ_LOOKUP steps. A pipeline that opens no cursor (`$collStats`) shows its stages.
- **A sharded explain** shows the merge, each shard as a row, and each shard's plan under it. A sharded aggregation shows the stages that run after the shards (the merger part) as the top rows, with each shard's own pipeline under `$mergeCursors`. The shards run side by side. A shard row and the merge row have no time or share of their own: their elapsed time shows in the step panel (Elapsed on the shard), and the stages hold the shares. The stages after the shards say that the server gives no numbers for them. The readout has no Returned, because the merge reports no count. A note under the readout, in the secondary text colour, says that the numbers cover the shard pipelines and that explain did not run the merge part, also when the merge part is `$mergeCursors` alone, and the Share heading's tooltip says that the shares are of the shards' measured time. An aggregation that the router sends whole to one shard, such as a `$match` on the whole shard key, shows that shard and its plan, with no merge row, and the readout gives that shard's returned count and its time, with the shard named in the tooltips. A finding under a shard names the shard, such as "COLLSCAN examined 2,018 documents of shop.sales and returned 303 on sh8b". The shapes were checked on clusters of MongoDB 7.0 and 8.0 with two shards.
- **The slot-based engine** (explainVersion 2): the steps are the query plan's, with the numbers the engine measured for each one. The plan's details name the engine, the namespace, the query hash, the plan cache key and the server version.
- **Findings:** a COLLSCAN, with what it examined and returned and the cause the plan shows: no index serves the filter, the planner chose the scan over a candidate plan that reads an index, or a `$natural` hint asked for the scan (a warning only when it kept under 10% of more than 100 documents, else a note; with Query planner, a note); a read other than a COLLSCAN that kept under 10% of more than 100 documents it examined (a warning), or under half of more than 50 (a note); a SORT in memory (a warning, with the documents it sorted and their size); an index scan that read more than ten keys a document, over 100 keys (a note); a stage that wrote to disk (a warning); a `$group` or GROUP that made more than 100 documents into under 5% (a note); a sort of more than 1,000 groups with no `$limit` after the group (a note); a `$lookup`, or MongoDB 8's EQ_LOOKUP or EQ_LOOKUP_UNWIND, that scanned the other collection (a warning, with the scans and the documents) or that reads it with no index known (a note); Atlas Search and Vector Search stages (a note), and one that is not the first stage (a warning); a pipeline that returned under 20% of its cursor's documents (a note); and an index read with no warning, as the good sign.
- **Index offers.** A collection scan, a SORT in memory and a `$lookup` offer the index that would serve them, as a `createIndex` command to copy and a Create index button that opens the dialog with the keys.
  - The keys follow the ESR rule: the equalities, then the sort, then the ranges. They include the predicates the chosen index already serves, read from its bounds when the plan has one index scan, so the offer extends that index. A multi-value bound is left out, an `_id` the query sorts by stays in the keys, and a sort of computed fields (after a transforming stage, after `$unionWith`, or of groups) is not used.
  - A filter with `$or` or `$nor` offers the index of the conditions beside it, when it has any, and a line says that Monghoul builds no index for the branches of an `$or`. A scan that a `$natural` hint asked for gets no offer; the hint and the rejected plans speak only for the plan and the shard they belong to, not for a `$unionWith`'s pipeline.
  - A scan of a time-series collection's buckets gets no offer, with a line that says why. A query on a view explains as an aggregation on the collection behind it. When the catalog says the tab's collection is a view, the offer stays and names its target, such as "Index on events, the collection behind the view bigEvents."
  - To judge the indexes, the query's collation is the one the server writes into the plan, with every field filled in. When the query names a collation, the command and Create index carry it as the query names it, because an index serves a string order only with the same collation. A query that names the simple collation keeps it. An offer on another collection, from a `$lookup` or a `$unionWith`, always carries the operation's collation, the simple one too, because the server reads that collection with it and an index made with no collation takes the collection's default. A sharded find's collation is read from each shard's plan; when the shards disagree or the plan does not give it, no index counts as covering.
  - An offer with a collation gets a name of its own, such as `status_1_en_2_iu9v`: the keys, the locale, the strength and a short hash of the other fields, so two collations that differ in any field get two names. The server refuses a second index with a name it already has, so a name that an index of the collection holds gets `_2`, `_3` and so on.
  - A compound offer of two fields that the plan says hold arrays is dropped, because MongoDB cannot build it. When the plan does not say, the offer has a note that MongoDB cannot build the index when two of its fields hold arrays in the same document.
  - An offer is dropped when an index of the collection already serves the same purpose: the offer's keys as a prefix of its fields in the same order, ordinary keys (a hashed, text or geo key serves no range and no sort), the same directions or their exact reverse, and the same collation, compared as whole collations, every field. When the plan does not give the query's collation, no index counts. A partial or sparse index does not count. When the only index that would serve is hidden, the finding offers the command that unhides it to copy, `db.runCommand({ collMod: ..., index: { name: ..., hidden: false } })`, which runs in a query tab, and no Create index. A `$lookup`'s offer is judged against the other collection's own indexes, and a measured `$lookup` that used an index offers none.
  - Create index shows only when the connection and the database behind the plan are known.
- **Rejected plans** sit closed under the table, each as a small table of its stages with the rows, the type and the alignment of the plan table. Compare candidates runs the query once at All plans and adds each rejected plan's trial: the documents it returned and examined, the keys, the time and the planner's score. It can be asked once per explain, and a failure says so and can be asked again. An explain run at All plans shows the trials at once. Each shard plans by itself, so a sharded query's rejected plans name their shard.

#### PostgreSQL, ClickHouse and SQLite

- **Explain** works on a PostgreSQL, ClickHouse or SQLite draft, and a typed EXPLAIN shows in the same view.
- **The readout** has the time, the rows, the planning time and the buffers read on PostgreSQL, the rows to read, the parts and the granules on ClickHouse, and the number of steps and tables on SQLite.
- **The table** adds the estimate with its error factor and the loops, when the plan has them.
  - A plan with no time, such as a PostgreSQL estimate, shows each step's own cost and its share of the cost. A ClickHouse plan shows the granules each read selects. A SQLite plan has no measure column.
  - The estimate column shows how far the planner's row count was from the actual rows, per loop, as a factor such as ×48, and says whether the planner expected more or fewer rows.
  - PostgreSQL's plan is read to 10,000 steps.
- **The step panel** adds the buffers a step read, wrote and found in the cache, the memory and the disk a sort or a hash used, the workers planned and launched, the rows a filter removed, and the I/O time.
- **Statements to copy:** CREATE INDEX, ANALYZE or VACUUM. A finding writes a statement only when it is sure of the table and the columns.
  - A PostgreSQL statement names the table with the schema the plan gives (Verbose), else the schema the query's text gives. It names the bare table only when the query names it bare too. When none of these confirms the table, the finding gives no statement, because a plan without Verbose can name a table that another schema also has.
  - A SQLite statement names a table only when the plan line gives it with its alias (`AS`) or the query's text names it. An alias is never taken for a table.
  - When a column is read through a text cast, such as a varchar column, the statement has a note: the index holds when the column is a text or varchar column, and for another type it needs the expression.
  - Advice that has no statement, such as work_mem or a skip index, shows as a line in the step panel.
  - Lossy bitmap blocks are a finding only when the recheck removed more rows than it kept and the step holds at least 10% of the plan. When every block is lossy, the finding says that an index such as BRIN gives whole blocks by design and names no setting, and a healthy BRIN scan has no finding. The finding names work_mem as the cause only when one index scan that is not BRIN feeds the bitmap; under a BitmapOr or a BitmapAnd it names work_mem only for an index that is not BRIN.
  - A plan analyzed with Row counts only has no time, so the rules that need a share of the time read the share of the planner's cost, and the good sign does not show beside a scan that such a rule names.
  - **PostgreSQL**, in a plan that ran: a Seq Scan that read more than 10,000 rows, removed at least 90% of them and holds at least 10% of the time (with a CREATE INDEX when the filter parses); an index scan whose filter or recheck removed ten times the rows it kept; a row estimate off by 10 times or more, named at the step where the error starts, when that step holds at least 10% of the time or drives a Nested Loop (with an ANALYZE of the table); a Nested Loop whose inner side ran 1,000 times or more; a sort, a hash or a bitmap that spilled; an index-only scan that read the table for more than 10% of its rows (with a VACUUM); a Gather that launched fewer workers than planned; a step that read most of its blocks from outside PostgreSQL's shared buffers (such a read can still come from the operating system's cache); and JIT above 20% of the execution time.
  - A sort that only returns the first rows of a table gets a note and a CREATE INDEX in the sort order, in a plan that ran or not. A plan that reads through an index, with no warning, is a good sign that names the table and the index, such as "sales.customers is read through customers_region_idx", unless a sequential scan holds 20% or more of the plan; a plan where no row estimate is off by 10 times or more is a good sign too.
  - **ClickHouse**: a primary key with a condition that names no prefix of the key and so skips no granule, in a read of 64 granules or more; a skip index that skipped no granule; a partition key that selects every part; and a plan that selects under 10% of the granules, as a good sign. These state the plan's selection before the read. Their advice names a skip index or a projection and gives no statement.
  - **SQLite**: an automatic index (a warning, with a CREATE INDEX when the table and the columns are known); a full scan of a table, with the table's rows when `sqlite_stat1` has them; a temporary B-tree for ORDER BY, GROUP BY or DISTINCT; a correlated subquery, which can scan a table each time its result is needed, and at worst reads every row of it each time; a join in a file with no `sqlite_stat1` (with ANALYZE); and a search through a covering index, as a good sign.
- **Explain options.** Explain is a split button on PostgreSQL and ClickHouse: the main part runs the saved choice, and the arrow beside it opens the menu. SQLite has no menu. The choice is kept for each connection, and the connection's other windows follow it.
  - **PostgreSQL** has a Mode, Estimate or Analyze, and the options Buffers, Verbose, Settings, WAL, Row counts only, Serialization and Planner memory. Estimate plans the statement and runs nothing. Analyze runs the statement to measure it.
  - WAL, Row counts only and Serialization measure a run, so they need Analyze. An option that the server's version does not have is off with the version it needs, such as "Needs PostgreSQL 17. This server runs 15." A typed EXPLAIN with such an option is refused before it runs.
  - A read's Explain sends Analyze and Buffers by default. A data change is never run: its Explain is the estimate, whatever the choice is.
  - The Run menu has no Estimate plan. The Explain menu's Mode has it.
  - **ClickHouse** has the kinds Plan, Analyze, Pipeline and Syntax. Plan asks for the indexes, the projections and the sort, and runs nothing. Analyze runs a SELECT through EXPLAIN ANALYZE to measure each step, and its readout shows the Execution time, the Rows read and the Peak memory. The menu lists it once the server answers that it has it (26.8 does, 26.3 does not). Pipeline and Syntax show the server's text as rows.
- **SQLite** plan rows name the table, the index and the constraint of each step, such as `SEARCH orders USING INDEX orders_by_day (placed_at>?)`. After the plan Monghoul reads the row counts of the tables from `sqlite_stat1`, which a file that never ran ANALYZE does not have. A query's alias is matched to its table when the statement is known.
- **Last run (ClickHouse).** A ClickHouse read's result has a Last run button. It loads the profile of that run from the server's `system.query_log`, and the query does not run again: the duration, the rows and bytes read and returned, the peak memory, the threads, the parts and marks selected, the spills, and the skip indexes, projections and join algorithms used. Findings of the run list with it: a run that read 1,000 times the rows it returned (over 1,000,000 rows), a spill, and a part of a distributed query. A counter above 2^53 shows as approximate, such as "about 9.0e15".
  - The server writes its log on an interval, so the profile can take about ten seconds to appear, and the button then offers Retry. A user with no grant on the log, and a server with no log, get a line that says so.
- An assistant reads the same plan through `query_explain` (§16).

### 5.6 Editing and contextual document actions

- A result keeps the exact BSON types its text cannot show: a whole-number double (shown as `2`, like an integer), negative zero (shown as `0`), a 64-bit integer shown as a number, a field that is undefined (shown as null), and a sub-document whose one key starts with `$` (shown like the type it names). Every view shows the same text as before. Edit Document, Edit Field, Clone, Insert from a document and inline editing carry those types, so saving a document writes back the types it read and leaves an undefined field as it is. An inline edit of a sub-document whose one key starts with `$` is refused with a message to use Edit Document, because the editor would open it as the type it names and save that type in its place. Copy Document writes those values as Extended JSON, for example `{"$numberDouble": "2.0"}`, which reads back as the exact type; an undefined field copies as `{"$undefined": true}`, which names it, though Extended JSON readers turn it into null. The types are kept for a query that returns a cursor (`find`, `aggregate`); values a script builds itself keep the types the driver gave it. Exports of a loaded result (JSON, CSV, Excel) cannot hold these types; they write a 64-bit integer with all its digits, also one inside an object a script built, and the other types as plain values.
- Primitive string, numeric, Boolean, date, ObjectId, and null values can be edited inline, from the Tree view, the Table view, or a nested viewer, also in the one document of a `findOne` result. Double-clicking the value opens the editor; Enter saves and Escape cancels.
- The editor opens on the value itself: the field covers the table cell, the tree row's value, or the nested viewer's value, and a small toolbar under it holds the type, Cancel and Save. Save shows a spinner while the write runs, and the value cannot change until the write answers. A Boolean is a true and false choice, a date drops its calendar under the field, a string with known values lists them under the field, and a string with a line break, over 200 characters, or grown with Alt+Enter edits in a text box where Ctrl+Enter saves. Tab moves to the toolbar. Alt+Down opens the type list.
- Enter and Escape give the keyboard focus back to the table cell or the tree row. An editor scrolled out of view keeps its text and hides; a key in it brings the value back into view, on its page.
- A string with a carriage return does not open inline, because the field would change it; Edit Document edits it.
- A click elsewhere closes an editor whose value has not changed; an editor with a change stays open and its toolbar flashes, so nothing is written or lost by a stray click. Double-clicking another value while an editor has a change opens nothing: the open editor's toolbar flashes and a message asks to save or cancel it first. Dragging the result panel down to a sliver cancels the edit and says so.
- The types a value can be changed to are String, Int32, Long, Double, Decimal128, Boolean, Null, Date, and ObjectId.
- Date editing supports time, presets, named time zones, and UTC offsets. It offers a calendar, hour/minute/second fields, a time-zone list showing each zone's current offset, and the presets Now, Today, Yesterday, Start of week, Start of month, and Start of year.
- Users can change a value's type where conversion is valid. Changing type carries the current value across where it can be read as the new one, and starts from a sensible value where it cannot.
- Known enum values are suggested without preventing custom input. Suggestions come from the analyzed schema for the field and filter as the user types.
- Write-protected connections require confirmation before inline changes.
- **Stage edits (off by default, §1.1).** With the connection's setting on, an inline edit and Delete Document or Delete Documents of a result wait in a draft and write nothing. The editor's button is Stage, and Enter stages. A delete asks no confirmation, because the review takes its place.
  - The table, the tree and the nested viewer show each staged value in place of the value as read, with a tint and a title that says it is not written. A document marked for deletion is struck through. Copy, export, the chart, the JSON view, Clone Document, Insert Document, Show Diff, Filter by This Value and the preview drawer use the documents as the database returned them.
  - A band over the result counts the pending changes, where a changed document and a deleted document count one each, with Discard, Review and "Apply N changes". A draft holds at most 100 changes, 1 MiB a value and 4 MiB in all. A value set back to the value as read is no change. The `_id` cannot be changed here. Edit Document, Edit Field in New Tab and Unset Field are off for a document with staged changes, and say why.
  - The menus offer Revert Field Change on a staged field, Undo Document Deletion on a deleted document, and Review Changes, Copy Draft and Discard Changes while the draft holds changes. Discard Changes asks nothing. Ctrl+K has Review pending changes, with no default key.
  - Review opens Review Changes, the same dialog as a SQL grid's (§21.9). One line names the collection, its database and the connection, and one counts the deletes and updates. Each change is one row, named by its `_id`. An update shows each changed field path with the BSON type of its new value, and the value as read struck through above the new value, as shell literals, or "absent". A delete shows the top-level fields of the document as read, in grey. Discard on a row takes that change out of the draft, and the review shows the rest; the last discard closes it. The code folds under one heading, with one `updateOne` or `deleteOne` for each change, each with Copy.
  - Apply on the band writes with no dialog. A draft that holds a delete opens the review instead. One script writes the whole draft, and Write Protection asks once for it. A refusal writes nothing and keeps the draft. The script goes to the connection, the database and the settings the result was read with, also after the tab was switched to another target.
  - There is no transaction. Each change is written on its own, in order: the deletes, then the updates. Each change gets a status: Applied, Not applied or Unknown. An applied change leaves the draft, and the result shows the written value or loses the deleted document. A change that was not applied stays in the draft with its reason, and the document whose update or delete matched nothing is marked. A change that fails stops the rest, which say "Not sent, because an earlier change failed."
  - An Unknown status, from a lost connection, a time limit or Stop while the apply runs, makes the draft stale. It keeps its changes and offers only Copy draft and Discard, and says to check the documents before a new apply.
  - The line over the result says "N changes applied." when every change was applied. Else it says how many were not applied or are unknown, and lists each change with its status and reason. Dismiss ends the line.
  - Each update names the value as read of each field it sets, so an update of a document that another client changed matches nothing and writes nothing. The check has four known limits: negative zero matches 0; a Decimal128 matches the same number with other trailing zeros; a whole number with no exact type matches an Int32, a Long or a Double of that value; and a regex stored with the x, l or u option reports a conflict that is not one.
  - Apply and Discard end a draft. Run, Load more, and a close, detach or reattach of the tab ask Pending Grid Changes first. A new result that no Run of the user discarded, such as an assistant's run, a change of the connection's settings and a deleted connection make the draft stale. An AI assistant's writes never stage, and an assistant cannot close a tab with pending changes.
- A value the chosen type cannot hold is refused with a message naming the limit, and nothing is written. The message stays on the editor, and Save and Enter are unavailable while it is showing.
- The refusals are: an integer that is not one or is out of Int32 range, a number that is not one, a decimal that is not one, a date that cannot be read or is empty, and an ObjectId that is not 24 hexadecimal characters.
- Failed inline saves restore the previous value, and the editor stays open with the server's reason under the field, so the edit can be corrected, or saved again as it is. Save sends one write at a time, and saving a value that has not changed writes nothing and asks no confirmation.
- Generated document edits address the document by its `_id`, of any type: a string, a number, an ObjectId, a decimal, a binary UUID or a compound key. A string of 24 hexadecimal characters stays a string. A save that matches no document reports the failure and restores the value.
- A document action writes to the connection and database the result came from, even after the tab was switched to another database, and at the connection settings the query ran with. After a connection's settings change, its shown results are read-only until the query runs again.
- A menu belongs to the result it was opened on. An open menu closes when a new result arrives, and an open inline editor closes the same way and says the edit was not saved; a save already running reports its own result instead.
- Contextual actions include:
  - Copy value, key, path, column name, or document.
  - Edit, insert, clone, or delete a document.
  - Filter by a value.
  - Unset a field in one or all documents.
  - Open generated operations as editable queries.
  - Select the document or row, which starts a multi-document selection.
- Actions that write appear only for stored documents of one collection: the cursor, the `toArray` array or the document that a `find`, a `findOne`, or an aggregation whose stages only filter, order, sample or trim fields returns. A projection that computes, slices or renames, a `$group` result, a join, and any value the script builds itself offer the copy and filter actions only, and an attempted edit says why it is not possible.
- A write that cannot run now stays in the menu, disabled, with the reason: the document has no `_id`, the connection changed or is gone, an edit is saving, or the result was saved by an older version and the query has to run again.
- Copy Value copies a value's exact text: an object or an array as Extended JSON with its exact types, a 64-bit integer with all its digits, a UUID as its text, other binary data as base64. Every copy reports a failure.
- Editing a value in place is offered for a simple value; an object or array offers Edit Field in New Tab instead.
- Unsetting a field offers This Document and All Documents, the second marked destructive.
- The table row's menu lists Insert Document once.
- Tabs generated from a result open next to their source tab, carry a title naming what they will do, and never run themselves.

### 5.7 Bulk actions and comparison

- Tree and Table views support selecting one, many, a range, or all documents on the page. A bar above the result reports how many are selected and offers the actions; the context menu offers the same set when it opens inside a selection of more than one.
- The Table and Tree views share one selection, so switching between them keeps it. Running the query again, Load more, a page change or a sort clears it, so a bulk action never acts on documents that took the old positions. A delete keeps the remaining selected documents selected.
- Right-clicking a row outside the selection makes that row the selection; right-clicking inside it keeps it.
- Selected documents can be copied or deleted as a group. Copying writes them as indented JSON, one object if only one is selected and an array otherwise.
- Deletion requires confirmation and can instead be opened as an editable query. The confirmation lists the identifiers it will remove, with a count of any beyond the first few.
- On a write-protected connection the same confirmation states that confirming will bypass write protection for this action; there is no second dialog.
- Deleted documents leave the result immediately and return if the server rejects the delete.
- Delete is not offered when the result cannot be attributed to a collection or is not stored documents. A selection that holds a document with no `_id` cannot be deleted, and the menu says so.
- Two documents can be compared side by side, chosen from any selection of two or more.
- The comparison supports choosing either document, swapping sides, and selecting a label field. Documents can also be labelled by row number, and the comparison is read-only, word-wrapped, and switches from side-by-side to inline on a narrow window.

### 5.8 Result export

- The export menu is a choice of scope followed by a choice of format: the loaded results or all matching documents, then JSON, CSV, TSV, or Excel. A line under the scope states what it will write: how many documents the loaded scope holds and whether more match, or, for all matching documents, that the query re-runs with the tab's `.limit()`, `.skip()` and result cap dropped.
- The export menu works from the keyboard. It takes the focus when it opens, the arrow keys move between the formats, and Escape or Tab past either end closes it and returns the focus to the Export button. Escape closes only the menu, and leaves a window-fullscreen result in fullscreen.
- The export menu opens above the Export button when the window has no room for it below, and scrolls when the window is too short for it on either side.
- The export button is unavailable, and says why, when the result is empty. A narrow panel shows it as an icon, with its name in the tooltip and for a screen reader.
- The command palette's Export results opens the export menu of the current tab's result, and the result's menu has Export Loaded Results. When the menu cannot open, because there is no result, the result is empty, an export runs or the panel shows no Export button, the palette says why.
- The loaded JSON export writes a single indented array of plain JSON, with MongoDB's type wrappers unwrapped to ordinary values — identifiers as hexadecimal strings, dates as ISO strings, binary as base64 — so it reads cleanly but does not round-trip back into BSON.
- A TSV export is a CSV export with a tab between the fields: a field that holds a tab, a quote or a line break is quoted.
- A CSV or TSV export begins with a UTF-8 byte-order mark, so a spreadsheet opens accented and non-Latin text correctly instead of decoding it in the system codepage. The result export always writes it; the collection-export dialog is where a switch to omit it lives, for a consumer that reads the mark as part of the first column name. A gzipped CSV carries the mark inside the archive.
- A CSV or Excel export flattens nested objects into dotted column names. The loaded scope also flattens arrays into indexed columns and takes its columns from every loaded document, in alphabetical order.
- The all-matching scope reads independently of the loaded result cap. It ignores a limit or skip written as a cursor call and one written in the query's options object alike, and it ignores outer pagination and limit stages while it keeps the limits inside nested pipelines.
- The all-matching scope is unavailable, and says why, for a result that cannot be re-read as documents — a write outcome, a count, or a single value. Those can still be exported under the loaded scope, which writes them as a one-document file.
- An all-matching JSON export writes relaxed Extended JSON, one document per line.
- A tabular export of all matching documents takes its columns from a sample of the first 1,000 documents, keeps them in the order the fields were first seen so the identifier stays leftmost, and names any field that appeared too late to be given one when the export finishes.
- An all-matching Excel export writes each array as a single cell rather than expanding it into columns, which the loaded-scope Excel export does.
- Before an all-matching export starts, Monghoul asks for confirmation once, stating that the export can read an unbounded number of documents. Where the query may modify data, the confirmation says so first and is presented as destructive. The export menu closes before the confirmation opens.
- The all-matching scope is refused while an assistant's query in that tab waits for review ("This query is waiting for your review. Approve or reject it on its card first."), because the export would run code nobody approved.
- The file name is proposed from the tab's title, marked for the all-matching scope and stamped with the date and time; the extension follows the chosen format, and the file goes wherever the save dialog is pointed.
- Long exports show progress and can be cancelled; cancellation or a failure removes the incomplete output, and a file that was already at the chosen name stays as it was. Progress, cancellation, and the background operation entry apply to the all-matching scope; a loaded export writes in one step and only reports when it is done. A loaded export names the result it came from: when the query ran again before the file was written, it writes nothing and says so. Each loaded export, and each export of the profiler's entries, shows in the operation history with its connection, database, collection and format. A loaded result with more 64-bit integers than Monghoul tracks exactly, one of them beyond 2^53, is not exported from the window; the message points to All matching, which reads every digit from the server. Covering the progress window with another window and then closing that one returns to the same export, which still shows its progress or its end. It does not send the export a second time.
- Completion and failure are both reported, naming the number of documents written or the reason it stopped.

---

## 6. Charts

- Query results can be drawn as ten kinds of chart: bar, horizontal bar, line, area, pie, scatter, single number, histogram, heatmap, and box plot.
- Charting is offered only for a result that is a list of documents or objects. Single documents, primitive values, counts, write outcomes, and explain plans have no Chart view.

### 6.1 The chart editor

- A result with no saved chart opens the chart editor. The editor draws the first suggestion for the result at once, as a draft that is not saved, and says "Suggested, not saved" beside Save chart. Save chart stores the draft with the tab.
- With no suggestion, the editor shows empty pickers, and the chart area says what to pick, such as "Pick a field for X", and what fits there.
- A result with a saved chart shows the chart alone, with Export chart and Edit. Edit opens the editor with the saved chart as its draft. Cancel returns to the saved chart, and Save chart replaces it. Beside Save chart the editor says "Unsaved changes" once the draft differs from the saved chart.
  - Edit and then Save chart with no change stores a chart that draws the same data. The save keeps every setting the data reads (the values, the split, the date interval, the sort and the limit) even where the editor does not offer that setting for the chart's type. A change of type or of a field drops a setting the new chart does not read, and so does a change of sort or limit on a type that has none.
- Save chart is unavailable until the draft is complete, and its tooltip names the field to pick.
- The editor shows up to five suggestions for the result, best first. Each one shows its chart type, its title and one line on why it fits the result, such as "day is a date over 30 days" or "channel has 3 values". The draft's own suggestion is marked.
  - One click applies a suggestion. When a suggestion replaces a draft the user changed, Undo brings that draft back. Any later change drops the Undo.
  - On a wide editor the suggestions are a rail at the left. On an editor under 720 pixels wide they are a row of chips above the controls, with the reason in each chip's tooltip.
- The controls read as one sentence: Chart and the chart type; X and its field, with "by" and the date interval for a date field on every kind except a scatter and a histogram; Y with the aggregation, "of", and the value fields; and Split by. A "+ Value" button adds a value field up to the kind's maximum, and "+ Split by" adds a split field. Each added field has a remove button.
  - The words follow the chart kind. A single number reads "Over" a date and "Show" its values, a histogram reads "Values of" its field, a heatmap adds Rows and reads "Cells" for its value, and a box plot reads "By" a category and "Spread of" its value.
  - The type picker lists Bar, Horizontal bar, Line, Area, Pie and Scatter under Charts, and Single number, Histogram, Heatmap and Box plot under More charts, each with its icon and one line on what it shows. A stacked bar or a stacked area that an older version saved is listed under "Saved by an older version" while the chart has that type.
  - A change of chart type keeps the fields and options that fit the new kind and drops the rest. A date X gets an interval where the new kind takes one.
  - The aggregation is Sum, Average, Min, Max, or Value. Value draws each bucket's value as it is, for a result that is already grouped. A chart that a count field was saved with also offers Count.
  - Row count is the first choice of the value picker on a chart that takes it. It counts the rows in each bucket, and the aggregation picker then hides.
  - On a narrow editor the controls fold behind one line that says the chart in words, such as "Line · day by Day · Sum of revenue". Save chart stays on that line. A click opens the controls, a suggestion folds them again, and an incomplete draft keeps them open.
- More options holds the options the chart kind takes, and only those:
  - Sort: Data order, Largest first, or Smallest first, then "by" Value (the first value), Name (the category as text, or as numbers when every category is a number), or one of the value fields when there are two or more. Offered for bar, horizontal bar, line, area, and pie. A date X is never re-ordered, because its order is the timeline.
  - Show: All, or the top 5, 10, 20, or 50 categories. Offered where Sort is. A limit with no sort keeps the categories with the largest first value.
  - Bins: Auto, or a count from 5 to 200 bins. Offered for a histogram.
  - Title: a title of the chart's own. The placeholder shows the title the chart builds from its fields.
  - Stacked: offered for bar, horizontal bar, and area. A line shows the box only while it is stacked, as an older version or an assistant can save it, and the box then turns the stack off.
  - As shares of 100%: offered for a stacked bar, horizontal bar, or area.
  - Trend line: offered for a scatter.
  - Legend: shown by default when the chart has more than one series. Offered for every kind except single number, histogram, heatmap, and box plot.
  - Value labels: on by default for a horizontal bar and off for the others, and each can turn them on or off. Offered for bar, horizontal bar, line, area, pie, histogram, and heatmap.
  - Second axis: offered for bar, line, and area once there are two value fields. Turning it on puts the last value on the right-hand axis, and a row per value then has an "On the right axis" box.
  - As a line: on a bar chart with two or more value fields, a row per value has an "As a line" box that draws that value as a line over the bars.
- The editor draws the chart at full size under its controls, and the chart is its preview. The chart dims while it catches up with a change. When the draft cannot draw, the chart area says why and what to pick.
- Leaving the Chart view discards an unsaved draft but not a saved chart.

### 6.2 Fields and suggestions

- Each field picker is searchable and groups its fields: Dates, Categories, and Numbers, in the order that fits the slot, then "Not useful here". The value picker also has Count, with Row count. Every field stays selectable, and a saved field the result no longer holds is listed under "Not in this result".
- Each field in a picker shows one short fact, such as "date · 41 days", "4 values", "0.5 – 1,240", "id · every value differs", "epoch s, read as a date", or "array · unwind in the query".
- Fields are offered as dotted paths through nested objects, down to six levels. A field is found wherever it first appears in the rows the editor reads. An array field is listed under "Not useful here", because a chart cannot read its values.
- The suggestions and the field facts read up to 5,000 rows: a result of up to 5,000 rows whole, and a larger one as its first 2,000 rows and an even spread of 3,000 more. The chart itself draws every row.
- Each field gets a role: a date, a category, a number, an identifier, long text, or an array.
  - A SQL result's column types are taken as declared. A text column of digits stays text, and a number column is never read as dates.
  - A field whose name reads as a time, such as `createdAt` or `ts`, and whose numbers are epoch seconds or milliseconds is read as dates.
  - Text that holds numbers, such as `"284.90"`, is read as numbers. A field of numbers that also holds some numbers written as text reads every value as a number, so a sum adds every row. Text with a leading zero, a plus sign, or a space, such as the ZIP code `"02134"`, stays text.
  - An identifier is never suggested as a value to sum. A field whose name names a measure, such as `amount`, `total` or `price`, is a number to sum even when its values run 1, 2, 3 in row order or take only a few values. An ID name such as `userId`, or ObjectId and UUID values, still make the field an identifier.
  - A rate, such as `conversionRate` or `durationMs`, is averaged, and an amount is summed.
- A result that is already grouped, such as the output of `$group` or `GROUP BY` with one row per key, is drawn as it is: its values take the Value aggregation and are not combined again.
- The editor shows a quiet warning line, with what to do, for a field the draft reads that is a problem: a category X with more than 200 values and no limit (with a "Show the top 10" button), a field of mixed types, and a field empty in more than a fifth of the rows. With no X picked and no suggestion, it also names the array fields, because they say why the result has nothing to suggest.
- Numeric detection recognises MongoDB's own numeric types, so a 64-bit integer or a decimal field plots its real values rather than reading as text.
- Date detection recognises ISO date text, with a `T` or a space before the time, and a zone of `Z`, `+02`, `+0200` or `+02:00`, or none. Text with no zone is local time, so `"2026-01-01"` is that day in every time zone. ISO text that names no real day, such as 31 February, is not a date. The suggestions and the chart read a date the same way.

### 6.3 The chart kinds

- Bar, horizontal bar, line, and area charts draw one or more values per category or date bucket. Without aggregation the first value in a bucket is used. Row count counts every row in the bucket whatever the value's type, while the other aggregations ignore values that are not numbers.
- Splitting by several fields joins their values into one series name with ` | `, a missing value is shown as `(null)`, and two series that would share a name are numbered apart. Two groups whose values join to the same text stay two series.
  - A split keeps the type of its value: the number 1 and the text "1" are two series, and the second is shown as "1 (2)". A 64-bit integer, a decimal and a number of the same value are one series. On the X axis the number 1 and the text "1" stay one category, because two ticks that both read "1" cannot be told apart.
  - An object or an array, as a split or on X, shows as its JSON text, so two different objects are two series or two categories.
- Date values can be grouped by hour, day, week, month, quarter, or year, or charted as each value.
  - The interval is suggested from the range the data covers, at about 30 buckets. A range under one hour gets no interval.
  - A grouped result takes that interval only when its own dates keep a bucket each. Otherwise it takes the first finer interval that keeps them apart, and with none, no interval.
  - Buckets are formed in local time. Week buckets start on Monday and are labelled by ISO week, with the year the ISO week belongs to.
  - A date axis has every bucket between its first and last date, an hourly axis across a clock change too. An empty bucket is 0 for a sum or a row count, and a gap for an average, a minimum, a maximum, or a value.
  - With the Value aggregation, a bucket that holds several rows shows the first, and a note says so: "Value shows the first of several rows in 3 buckets, up to 2 rows in one. Pick Sum or Average, or a finer interval." The last clause shows only on a date axis. A heatmap's cells carry the same note.
  - Choosing a different date field keeps the interval; choosing a field that is not a date clears it.
- A stacked chart can draw each category's parts as shares of 100%, with the share and the value in the tooltip. A value below zero cannot be a share, so the chart then draws values and a note says so.
- A bar chart can draw some of its values as lines over the bars.
- A pie draws one value as a donut, one slice per category, with percentage labels when labels are turned on. Where the label sits depends on the room there is: a wide enough panel writes it outside the ring with a leader line, and a narrow one writes the percentage on the slice, because an outside label needs more width than a small panel has beside its legend. The category name comes from the legend or the tooltip in that case.
  - Two outside labels never draw on top of each other. Where they would, the second is left out rather than overlapped, and its category is still named by the legend and the tooltip.
  - A pie that `chart_set` saved with several series draws the first and says which one it draws and how many it leaves out.
- A scatter of a numeric X draws one point per row that holds a number at X and at Y, so two rows with the same X are two points. A scatter of an X that holds no numbers plots the aggregated categories.
  - A scatter can show a linear trend line, fitted per series on every point, dashed, and left out of the tooltip. A series with fewer than two points, or with no spread along the X axis, gets none.
- A single number shows one to four big numbers, each the aggregation of a value field over every row, with its label under it, such as "Sum of orders" or "Row count".
  - A number shows every digit where it has nine digits or fewer and fits the panel, and an abbreviated form otherwise. Its tooltip has the exact value.
  - With a date picked for "Over", each number has a sparkline of its value per date bucket.
  - With no aggregation and more than one row, each number is the first row's, and a note says so.
- A histogram counts the rows in each range of one number field. Auto picks 5 to 50 bins from how the values spread, and the user can pick a count from 5 to 200. A note says how many rows hold a value that is not a number.
  - A bin's label writes its edges in scientific notation when the bin is narrower than 1e-6 or wider than 1e15, and the bins of very small values keep their own width.
  - Values whose range is too wide to divide, such as -1e308 to 1e308, draw no bins, and the note says "The values of amount span more than the chart can divide into bins."
- A heatmap draws one value in each cell of two categories: X, or the date buckets of a date X, against the categories of a Rows field. With a date X, "Weekday and hour" in the interval picker draws the weekday, Monday to Sunday, against the hour of the day, in local time. Each axis keeps at most 50 categories: the latest date buckets, or the categories with the largest totals, and a note says how many it shows.
- A box plot draws the spread of one value field per category of an optional X, or of every row in one box with no X. A date X can take an interval, one box per date bucket.
  - A box holds the minimum, the quartiles and the maximum. The whiskers end at the last value within 1.5 times the box's height, and a value past them is drawn as an outlier point.
  - The chart keeps at most 50 boxes and the 200 most extreme outliers of a box, and a note says what it cut. A category with fewer than five values draws its values and no box, and a note names it.

### 6.4 The drawn chart

- A saved chart shows a header with its title and one line that says the chart in words: the value, the X, the split, and the shape of the data, such as "Sum of orders · by day · 30 days · 5,512 in total", "top 10 of 38", "5 bins · 60 rows", or "4 boxes". A chart with no title of its own takes one built from its fields. A single number has no line.
  - The total shows only for a sum or a row count of one value. A chart of averages, of minimums, or of two different values shows no total.
  - An hourly chart's line says "local time".
- Notes about what the chart draws show as quiet lines above it: categories, rows or outliers cut, too few values for a box, values that are not numbers, several rows in a bucket under Value, a range too wide for bins, and a date X with no dates. More than two notes fold behind one "N notes" line.
- A chart never rounds a value in silence. A measured field, or the X field of a scatter chart, that holds a 64-bit integer beyond 2^53, a Decimal128, a PostgreSQL numeric, or a number stored as text with more than 15 digits is drawn as an approximate number. One line above the chart names the field, and its Details say the table, copy and export keep the exact values. A Long inside an object the query built, which the result text shows rounded, gets the same note on any field the chart reads. The editor shows the same line above its chart. An assistant's `chart_set` saves such a chart and adds the note to its answer.
- A date axis draws short labels flat, such as `1 Aug`, `14:00`, `Aug`, `W31` or `Q3`, with the year on the first label and where the year changes. The tooltip names the whole bucket.
- A category axis draws its labels flat when they fit and at 45 degrees when they do not, and cuts a long label with an ellipsis. Labels that share a long start, such as `customer-0042` and `customer-0107`, show the part that differs. The tooltip names the full category.
- Number labels sort as numbers, so `2` comes before `10`.
- Lines are straight, and a value axis has gridlines. Past 30 labels a line hides its points, except in a series with a gap.
- A dual-axis chart names each value axis after the series it carries.
- A zoom slider appears past thirty categories, and scroll and pinch zoom the plot.
- Hovering a chart shows the values under the pointer; a legend entry toggles its series.
- Large numbers are abbreviated with K, M, and B on axes, labels, and tooltips.
- Series colors follow the active theme's chart palette and cycle through it; there is no per-series color control.
- A result with no documents says so in place of the chart. A saved chart that cannot be drawn says so and offers Edit chart rather than leaving the panel blank.
- Chart configuration persists with the tab and favorites, and survives re-running the query, including a re-run that returns nothing, which leaves an open editor as it was. A re-run gives a fresh draft the user has not changed the new first suggestion; a changed draft and a saved chart stay as they are.
- A chart configured by an AI assistant appears in the tab immediately and switches the panel to the Chart view; it closes an open editor only when the configuration actually differs.
  - An assistant's `chart_set` accepts every field the editor offers, including a field that first appears late in the result.
- Export chart saves the chart as a high-resolution PNG file with a theme-appropriate background.
  - The image is rendered at four times screen resolution onto the theme's background colour, and carries the chart's title and any rounding note.
  - A save dialog proposes a name built from the chart title and the date, and the export is silent if the dialog is dismissed.
- Charts support tab and window fullscreen modes, as every result view does.
- On a narrow result panel the saved chart's Export chart and Edit become icons.

---

## 7. Tabs and workspace

### 7.1 Tab types and how they open

- Supported tab types are Query, Markdown, JSON Viewer, Database Map (§9.6), Cluster Monitor, User Management, the SQL draft of PostgreSQL, ClickHouse and SQLite (§21.6), and the Redis key browser and command console (§23.3, §23.4).
- Markdown tabs provide editing, a side-by-side split, preview, a formatting toolbar, autosave, GitHub-flavored Markdown, syntax highlighting, and task lists.
- The preview renders Markdown only. Embedded HTML is not rendered, so an image or a GIF has to be written with Markdown's own `![alt](url)` syntax rather than pasted as an `<img>` tag.
- An image written as a `data:image/…` address shows at once. An image from the internet shows as a placeholder that names its host, with a Load action, because the app loads no image from the internet by itself. Load reads that one image through the app's local service: an `https` address on a public host only, with no cookie, no redirect, at most 5 MB and 10 seconds. When it cannot be read, the placeholder says why and offers to open the address in the browser. An image that fails to show says so instead of leaving a broken image.
- Markdown tabs can be saved as favorites and updated from the tab, as query tabs can.
- A markdown tab with no content opens in the editor with the caret in it; a tab that already has content opens in preview.
- JSON tabs show their content read-only, in a syntax-highlighted editor.
- A tab of a kind this version does not recognize says so instead of leaving the panel blank.
- Where each kind comes from:
  - Query tabs open by double-clicking a collection in the sidebar, from a collection's context menu, from the focused row's primary action, from the command palette, from a favorite, from an operation-log entry, from a recorded assistant call, and from a result view's generated delete, edit, insert, and filter queries.
  - A query tab needs a connection and a database, so there is no blank one to create: the tab strip's add button offers a new query tab by opening global search to pick a collection.
  - Markdown tabs open empty and untitled from the tab strip's add button, or with content from a markdown favorite.
  - Cluster Monitor and User Management tabs open from a connection's context menu (Cluster Monitor, Manage Users). Each click opens another tab.
  - A Database Map tab opens from a database's or a collection's context menu, or from the command palette. There is one per database: opening it again focuses it.
  - No menu creates a JSON Viewer tab; one exists only where the app or an integration opened it, and it then behaves like any other tab.
- Where a new tab lands depends on how it was opened:
  - The tab strip's add button opens into that strip's own panel.
  - A query generated from a result view lands immediately after the tab it came from.
  - Everything else lands in the workspace's original panel, whichever panel is active at the time.
- A new tab becomes the active tab of the panel that receives it, and makes that panel the active one.
- A query tab created with no code is given a starter find query rather than an empty editor.
- A query tab opened by a user action can run on open (§3.4).
- There is no limit on how many tabs a panel holds.

### 7.2 The tab strip

- A tab carries an icon for its kind, a dot in the color of the connection it belongs to, and a marker when an AI client opened it over MCP. The active tab is underlined and a running query is drawn on the tab's own top edge. There is no unsaved-changes marker, because editors autosave. A tab whose save failed shows Not saved.
- Color in the strip means one thing: which connection a tab belongs to. Selection and execution are drawn in the interface accent, the same on every tab.
- A left click activates a tab; a right click opens its menu without activating it; a completed middle click closes it, and a middle press that ends elsewhere does not.
- Each tab has a close control, revealed on the active tab, on hover, and on focus. The slot keeps its width, so nothing shifts as the pointer crosses the strip.
- The strip scrolls sideways with the mouse wheel, fades on whichever side has tabs off screen, and scrolls the active tab into view.
- The "…" button at the end of the strip opens the All tabs menu, which lists every tab in the panel in strip order. A row shows the tab's kind icon in its connection color, its title, the name of its connection when the title does not already say it, and the AI, Not saved and Running marks. The tab on screen has the selection ground. A disabled tab is shown and cannot be opened. The list grows up to most of the window height, so a long list is not cut to a few rows.
- With seven or more tabs the menu has a search field, which takes the focus when the menu opens. Every word typed has to match the tab's title or its connection name, and a new search starts on the first match. With fewer tabs the list itself takes the focus.
- In the menu, Up and Down move the highlight and wrap, Home and End jump to the ends, Enter opens the highlighted tab and closes the menu, and Delete closes the highlighted tab and keeps the menu open. While the search field holds text, Delete edits the text. Escape, Tab, a click outside or the "…" button closes the menu, and the focus goes back to the "…" button. The ✕ on a row closes that tab without opening it.
- A panel with no tabs says so, points at double-clicking a collection and at the right-click menu, and offers a button that opens global search.
- Dragging the empty part of a tab bar moves the window, and a double click there maximizes or restores it. A tab, its close button and the two buttons at the end of the strip do not move the window.
- While more than one panel is open, the active one is marked.
- The tab strip is a keyboard-navigable tab list: it takes a single stop in the tab order, Left and Right move between tabs, Home and End jump to the ends, Enter opens the tab focus is on, Delete closes it, and F2 renames it. Moving between tabs does not open them; closing one keeps focus on its neighbour. Each tab is announced with its selected state and the panel it controls, and inactive panels are skipped by assistive technology.
- Arrow navigation wraps at both ends and steps over a disabled tab rather than onto it. Keys typed into an open rename box are left to the box.
- Tabs can be reordered from the keyboard: Space picks the focused tab up, Left and Right move it, Space or Enter drops it, and Escape puts it back. Enter opens a tab that has not been picked up; Space does not, because it is the pick-up key.
- A tab held by the keyboard stays in its place in the strip, dimmed, while a preview of it moves. A caret marks the position it will land in. Screen readers are told which tab was picked up, which tab it is over, and where it was dropped, by name.

### 7.3 Renaming and cloning

- A tab is renamed in place by double-clicking it, by pressing F2 on it, or from its context menu. The current name is pre-selected, Enter commits, Escape restores the previous name, and an empty name is discarded.
- A committed name is trimmed of surrounding spaces.
- Renaming a tab that is linked to a favorite renames that favorite with it.
- Cloning waits for the query's save, so the copy holds the text on screen. If the save failed, the tab is not cloned and a message says why.
- Cloning is offered for query and markdown tabs only, from the context menu and from the clone shortcut; the two agree, so the shortcut is passed through on any other kind.
- The copy lands immediately after the original, is named after it with a copy suffix, becomes active, and carries the original's view type, pinned columns, table, tree and chart configuration along with the result it was showing.
- A cloned tab keeps the original's AI attribution, because the copy holds the same authored content. It does not keep the link to a saved favorite: the copy is a new unsaved query.

### 7.4 The tab context menu

- A tab's context menu is grouped: what the tab can do, renaming it, where it lives, and closing it.
  - Query tabs get Execute Query — Stop Query while it is running — Clone Tab, and Reveal in Sidebar. Execute Query and Stop Query act on the tab you opened the menu on, with the same save wait and confirmation as the toolbar.
  - Markdown tabs get Clone Tab. Cluster Monitor, User Management and JSON Viewer tabs get neither.
  - Every tab gets Rename Tab, Rename Panel, Open in New Window, and Close Tab.
  - Split Right, Split Down and Close Other Tabs are off while the panel holds only this tab, and say why.
  - Move to appears only when another panel exists, and names each target panel by its own name or by its position in the layout.
- Reveal in Sidebar reveals the first collection named in the query's code; failing that, the collection the last result came from; failing that, the tab's database. The code leads, so a collection changed in the code is revealed before the query runs. Driver methods are not mistaken for collection names, and both quoting styles and the shell's dot shorthand are understood.
- Open in New Window detaches the tab once its text is saved.
- When an AI client has opened tabs over MCP, the same menu offers to close all of them at once — counted in the label, across every panel in the window, not just the one you right-clicked in. Tabs already detached into their own windows are not included, and the item is withheld when the only AI tab is the one right-clicked.
- Close Other Tabs and Close AI Tabs close as one action. If some of the closes fail, the ones that succeeded stay closed, the strip is re-read rather than reverted, and the failure names how many of how many.

### 7.5 Activation, closing, and restoring

- A tab closes only after its text is saved. A tab whose text did not save stays open with its text, and a toast says "The tab was not closed" with the reason. When several tabs close at once, the tabs that saved close, the others stay, and one toast says "A tab was not closed" or "N tabs were not closed".
- Closing the active tab selects the tab that took its place, or the last one when it was at the end. Closing the last tab in a split panel removes that panel; the workspace always keeps at least one panel, and the last one is never removed.
- Closing a tab cancels the query it was running, by whichever route it is closed. A background operation started from a dialog is not cancelled by closing that dialog: it continues and remains cancellable from the footer's current-operations panel.
- Closing a tab that an AI client is waiting on declines that request, and the decision is recorded as the user's or the assistant's according to who closed it.
- Deleting a connection closes its Cluster Monitor, User Management and Database Map tabs. Its query tabs stay open and say "Connection unavailable" (§1.1).
- The hundred most recently closed tabs can be restored, most recent first, or by picking one from the command palette's recently-closed list.
- A restored tab comes back with its title, code and view configuration, is appended after the tabs already in its panel, and becomes that panel's active tab. Its query result is not kept, so the query has to be run again.
- A query tab saved by a newer version of Monghoul opens as a notice with its query, read-only, and Copy query; it has no toolbar and does not run, and nothing changes the saved tab, so the newer version opens it as it was. Cloning it gives a tab of this version with the same query. A saved query whose view settings are damaged opens with those settings at their defaults.
- Restoring names a tab that is actually closed: an unknown tab, or one that is still open, is refused and nothing moves. With nothing to restore, the app says so rather than reporting a failure.
- Once the hundred-tab list is full, the oldest closed tab is dropped and can no longer be restored.
- Closing a tab from the strip, the menu, the keyboard, or middle-click paints the change immediately and puts the tab back if the close does not land.
- Tab index shortcuts, next and previous tab all move within the active panel and wrap at its ends. Next and previous panel step through the panels in layout order, wrap, and activate that panel's own active tab.

### 7.6 Panels and layout

- Workspaces support horizontal, vertical, and nested panel splits.
- Split Right and Split Down move the tab into a new panel beside or below its own, evenly sized.
- A tab dropped on a panel's left, right, top or bottom edge splits that panel and opens in the new half, after a brief rest in the edge band. The new panel takes the half the tab was dropped on.
  - The half is previewed and named — Split Left, Split Right, Split Up, Split Down — before the drop, and a drag merely crossing the panel never arms it.
  - Moving between bands re-starts the rest; staying in one holds the preview steady.
  - Aiming at a tab strip cancels the split: the insertion caret owns that drop.
  - An edge is withheld when the resulting halves would be too small to be usable panels, and a panel always keeps a middle that is a plain drop rather than a split.
  - An edge is also withheld when the tab being dragged is the only tab of the panel it would split, which would end where it started.
  - Available from a single-panel workspace.
- The first successful split shows a one-time tip about dragging tabs between panels and managing the layout from the command palette.
- Panel dividers are resizable and no panel can be dragged below a tenth of its container.
- Panels can be named from the tab context menu. A name is trimmed, must not be empty, and is capped at 100 characters.
- A panel's name is not painted on the panel; it identifies the panel in the Move to menu and beside a tab's row in the command palette. An unnamed panel is numbered by its position in the layout.
- A panel disappears when its last tab is closed, moved out, or detached, unless it is the last panel in the layout. The last panel is never removed, and it shows the empty state.
- A panel closes whenever another panel is open, the workspace's original panel too. A panel closed while it still holds tabs hands them to the workspace's original panel, or to another open panel when the original is the one that closes, and one of them is selected there unless that panel already has an active tab.

### 7.7 Moving tabs between panels

- Tabs can be reordered within a strip and dragged between panels; Move to in the context menu does the same without a drag.
- A drag inside or between strips shows an insertion caret and the tab lands exactly where the caret is, not at the end. A drop past a tab's midpoint lands after it, before it otherwise.
- A drop on a panel's body rather than its strip appends to that panel, and the receiving area says so instead of drawing a caret.
- The tab being dragged leaves the strip while it is in flight rather than leaving a hole, and travels as a chip showing its title and its connection mark.
- Dropping a tab back where it started, outside every panel, or on itself changes nothing. Cancelling a drag leaves no preview, caret, or highlight behind.
- Moving a tab preserves its editor text, result, pagination, preview, toolbar, row selection, and feature-specific state. Editor undo history, caret position, folds and scroll offsets are not carried across a move.
- A move that empties its source panel hands that panel's selection to another of its tabs first, and then removes the panel if it can be removed.
- A move whose target no longer exists is refused rather than applied halfway, and the layout is left as it was.

### 7.8 Live and suspended tabs

- One tab per panel is live: each panel's active tab. Every other open tab is suspended, and a detached window's tab is always live.
- Making a tab inactive does not itself cancel a running query or a background operation. Queries end through completion, timeout, explicit cancellation, or a newer run on the same tab; background operations continue and remain cancellable from the footer's current-operations panel.
- Inactive tabs pause tab-owned polling, automatic refreshes, and display timers. A resumed timer is recalculated from the underlying operation time rather than continuing from a stale displayed value.
- Non-mutating reads owned only by an inactive tab may be abandoned. When the tab resumes, stale or missing data is fetched again and partial abandoned responses are not applied.
- Editor, result, pagination, preview, toolbar, and feature-specific state remain available after resume.
- A suspended tab is woken only by becoming its panel's active tab again; nothing else wakes it.

### 7.9 Detached windows

- Any tab can be detached into a separate window and later reattached.
- Detaching removes the tab from its panel, hands that panel's selection to another of its tabs, and removes the panel if that leaves it empty and removable.
- A detached window shows exactly one tab, and no more can be added to it. Its titlebar names the connection and database for a query tab and the tab itself otherwise, shows the tab's kind icon in the connection color as the tab strip does, carries the AI marker where it applies, and holds the control that merges the tab back into the main window. A query tab whose connection was deleted names it "Connection unavailable".
- A detached window has that tab's toolbar, its dialogs, the AI review banner, and interface zoom. Run, Save favorite, Format code, Close tab and Ctrl/Cmd+K work there. Run starts the window's query, and Close tab closes the window. Tab switching and panel switching shortcuts belong to the main window.
- A detached window has its own command palette. It lists open tabs, recently closed tabs, favorites, collections and commands, and it has no database or connection rows, because those only move the main window's sidebar. A row that opens or shows a tab does it in the main window and brings that window forward.
- A query that was running when the tab moved to its own window, or back, still shows as running and can be stopped.
- A tab moves to its own window, back to the main window, or closes with its window only after its text is saved. When the text did not save, the tab and the window stay open with the text, and a toast says why: "The tab was not moved to a new window", "The tab was not moved back" or "The window was not closed".
- Interface zoom is one setting for the whole app, so a detached window follows a change made anywhere else.
- Reattaching returns the tab to the workspace's original panel, makes it active there, and closes the detached window. A reattach that fails leaves the window open and can be tried again.
- Closing a detached window closes its tab, once its text is saved, and that tab can be restored like any other closed tab. Closing it while an AI client is waiting on that tab declines the request, exactly as closing the tab in the main window does.
- A detached window's size and position are remembered as it is moved and resized, and are written before it closes rather than lost to a quick quit.
- Every detached window from the previous session reopens at its stored size, position and maximized state when the app starts. A window whose stored geometry cannot be read opens at the default size and position.

### 7.10 Persistence and restore

- Layout, panel sizes, panel names, each panel's active tab, and the active panel persist across restarts, as do the open tabs themselves and their results.
- Per-tab state that persists includes the result view type, pinned columns, table and tree configuration, chart configuration, the document preview, page size, editor and result split, editor or builder mode, the aggregation builder's stages, read preference, and result fullscreen. Markdown content and a Cluster Monitor's poll interval persist the same way.
- A query still marked as running when the app closed is not shown as running when it reopens.
- A first run, or a workspace that cannot be read, opens as a single empty panel rather than an error.
- A stored layout that cannot be read is rebuilt rather than refused, and the tabs it held are not discarded.
- The main window's size, position and maximized state persist and are restored at startup. Stored bounds too small to be a usable window are ignored; bounds that would put the window off screen keep the size and center the window instead. A maximized window is sized and positioned first, so unmaximizing it lands somewhere sensible.

### 7.11 Finding tabs

- Tabs can be searched by title and by query code, over open tabs, closed tabs, or both.
- A search can be narrowed to a tab type, to a connection, to a database, and to tabs that carry a chart, and is returned a page at a time.
- Results are ordered most recently closed first, then most recently used, then newest — so a search over open tabs is a recency list.
- A tab dropped from the closed list because the hundred-tab cap was reached is no longer found by a closed-tab search.

---

## 8. Import, export, and copy

The app reads and writes only the files and directories that the user chooses in its file dialogs.

This section describes MongoDB. The imports and exports of PostgreSQL and ClickHouse are in §21.4, of SQLite in §22.5, and of Redis in §23.3.

### 8.1 Import

- Collection imports support JSON, Extended JSON, NDJSON, gzip-compressed JSON, CSV, TSV, and Excel.
- Import is offered in three places: into a named new collection from a database, into an existing collection, and a whole directory into a database from the connection menu.
- The format selector offers JSON/EJSON, CSV/TSV and Excel. A file's extension is read in any letter case, so `Orders.XLSX` is an Excel file.
- The file picker filters by the selected format: `.json`, `.jsonl`, `.ndjson`, `.gz` for JSON; `.csv`, `.tsv` for CSV; `.xlsx`, `.xls` for Excel.
- Choosing a file sets the import format from its extension, suggests the collection name from the file name, and selects the tab delimiter for a .tsv file. A file whose extension is not recognised leaves the format as it was.
- The suggested collection name is the file's own name without its extension, and it is filled in only while the field is empty — a name the user typed is never overwritten.
- Importing into an existing collection offers no name field; the target is the collection the action was started from.
- Import strategies are insert, upsert by identity, and drop then insert.
- Under insert, a document that the collection already holds is skipped and counted as a duplicate, not as a failure, and the other documents still land.
- Upsert matches on `_id`; a document that carries none is inserted. An empty `_id` cell of a CSV or Excel row counts as none.
- Drop then insert is destructive. When its target is write-protected, Monghoul requires confirmation before dropping the collection.
- Users can stop on the first error or skip invalid records. Skipping is the default. A record that does not parse is an error too.
- An import that skipped a record or a refused document ends with a warning that says how many failed and names the first one with its place in the file. One document that is too large does not take the others of its batch with it.
- An import ends with an error when the server takes no more documents, such as after a lost connection or without the right to insert. The error says how many documents were imported until then.
- CSV and TSV imports support delimiter selection and header configuration. Without a header row, columns are named `field1`, `field2`, and so on in file order.
- The delimiter choices are comma, tab, semicolon, and pipe.
- Type inference is on by default and is not offered for JSON, which already carries types.
- Type inference keeps a code as text: a number with a leading zero or a plus sign, one with more digits than a number keeps (such as `12345678901234567890`), and a bare `1e5`. A number with an exponent as programs write it, such as `1e-07` or `1.5E10`, is read as a number.
- CSV, TSV and JSON files are streamed rather than read whole, so import memory does not grow with file size and there is no practical size ceiling. Progress for these reports the share of the file read. A JSON array of documents, NDJSON, concatenated JSON and a gzipped dump are all streamed; the rare file that is none of those — a top-level scalar, or an array of plain values — is read whole and refused over 500 MB, with a message that says to split it. For a gzipped file the 500 MB is measured after decompressing, so a small archive of highly repetitive documents can still be refused. Excel imports still read the whole workbook.
- A document in a JSON import that will not parse, or that is no object, is skipped and counted; it does not fail the whole file. A file in which every document is unparseable finishes with nothing imported rather than failing.
- Under the drop-then-insert strategy the file is read before the collection is emptied, so a file that cannot be read leaves the existing data in place. An Excel workbook is additionally parsed and checked for a sheet first.
- A row with more or fewer cells than the header row is imported rather than failing the file.
- A leading UTF-8 byte-order mark is stripped from JSON, NDJSON, gzipped JSON, CSV and TSV imports, and from an imported theme file, so a file written by Notepad, by PowerShell, or exported from Excel as "CSV UTF-8" imports with its first field named correctly. A U+FEFF inside a value is kept.
- Importing one collection and importing a whole database apply identical parsing and type inference to the same file.
- An Excel import reads the workbook's first sheet and takes its first row as the column names. A cell with no value is imported as null, and a rich-text cell is imported as its plain text. A formula is imported as its last result and a link as its text, also in the first row.
- An Excel cell the workbook itself formats as a date is imported as a date; a plain number is imported as a number and never re-read as a date serial.
- Text-based tabular imports can infer numbers, Booleans, null values, and cells holding a JSON object or array; an empty cell is imported as null. Inference does not produce ObjectIds.
- A column typed as Boolean reads true, t, yes, y, on and 1, and false, f, no, n, off and 0, in any case. Any other text is imported as null.
- Inference recognises a date only from an ISO-style leading `YYYY-MM-DD`. Identifier-shaped values such as `order-1`, `sku-2`, or `Q1-2024` are imported as text.
- With inference off, every cell is imported as the text the file holds.
- Entire databases can be imported from a directory, one collection per file, with the number of matching files reported before the import starts. Files whose extension does not match the chosen format are ignored, and so are folders, each collection takes the file's name without its extension, and the import cannot be started when nothing matches. A database import refuses a directory where two files name the same collection, before it writes anything.
- A database import reports overall progress weighted by file size. A file that cannot be read is skipped, and the end of the import says so with the first reason. The import fails when no file could be read. With "stop on first error" set, a failure in one file abandons the files after it, and a server that takes no more documents ends the import in any case. Every collection the import started shows in the sidebar and on the Database Map when the run ends, also after a failure or a stop.
- Long imports report progress and can be cancelled; documents already imported stay in the collection. A cancelled run is recorded as cancelled rather than as a success or a failure.
- An import window that another window covers comes back with its file, its options and its progress, and follows the same import.
- Progress for a streamed file counts the documents imported and how many failed; an Excel import counts them against a known total.
- A finished import announces how many documents landed, and opens the collection when the import created it. An import that fails or is stopped after it created the collection still lists that collection in the sidebar and on the Database Map.
- The dialog stays open when an import cannot be started, so the file, name or options can be corrected, and closes itself shortly after a run finishes.

### 8.2 Export and copy

- Collections can be exported as:
  - Extended JSON in canonical or relaxed form, as an array or NDJSON, with optional formatting and gzip compression. Relaxed is the default and is lossy for 64-bit integers above 2^53 — see §17.
  - CSV with a configurable delimiter, array flattening, an optional UTF-8 byte-order mark, and optional gzip compression. Escape Formulas, off by default, puts a `'` before text that starts with `=`, `+`, `-` or `@`, so a spreadsheet does not run it; a plain number such as `-5` stays as it is.
  - Excel.
  - A MongoDB collection on the same or another connection.
- Format-specific options are behind an "Advanced options" disclosure, closed when the dialog opens. Excel has no options of its own.
- Pretty printing is on by default for JSON; the CSV byte-order mark is on by default, because without it Excel reads a non-ASCII file in the system codepage. In a compressed CSV the mark is written inside the archive, where a reader finds it after decompressing.
- Turning compression on or off after a file is chosen clears the file, so the user chooses it again and it gets the right extension. A compressed export proposes a `.json.gz` or a `.csv.gz` name.
- An export that fails before it starts clears the chosen file, so the user chooses it again before a retry.
- Export scope can be constrained by a document limit and MongoDB filter. A filter that is not valid JSON fails the export with a message quoting it.
- CSV and Excel columns are the union of the fields found in a sample of the export, not the fields of its first document, so a field only some documents carry still gets a column. A field that first appears after that sample has no column, and the export reports which fields those were — up to fifty are tracked and the first few are named in the message.
- Columns keep the order the fields were first seen in, so `_id` stays leftmost and the document's own shape is recognisable.
- Nested objects are flattened into dotted column names. Arrays are written as text unless "Expand Arrays by Index" is on, which gives each element its own column.
- An Excel export names its sheet after the collection.
- Collection copy supports insert, upsert, and insert-only write modes. Documents the target refuses — a duplicate identity under insert, most often — are reported as skipped alongside the count that landed. Under insert-only, documents the target already holds are expected and are not reported as skipped.
- Copy's upsert mode matches on `_id` and sets the source document's fields on the match, so a field the target has and the source does not is left in place.
- Collection copy can include non-identity indexes and preserve their supported options. An index the target refuses is skipped and the copy continues.
- Copying a collection onto itself — same server, database and name — is refused at once, before any work starts. Two connections with the same connection string count as the same server. The AI access tool `mongodb_collection_copy` refuses it the same way. A copy that fails or is stopped after it created its target still lists the target in the sidebar and on the Database Map.
- A copy creates its target carrying the source collection's own creation options — validator, capped settings, collation, and TTL. A target that already exists keeps its own options. An empty source collection is created on the target rather than skipped.
- Copying a view copies the documents it currently returns into an ordinary collection; the view is not recreated.
- A copy writes into the target, so a protected target asks for confirmation before it starts. The source is never asked about — copying out of a protected connection writes nothing.
- Dragging a collection or a database onto another connection in the sidebar — or a collection onto another database on the same connection — opens the copy dialog with that target already filled in. A drop that would not move anything is refused.
- Entire databases can be exported or duplicated with indexes, covering either every collection or the ones chosen from a searchable list. The list is searchable once the database holds more than five collections, offers select-all and deselect-all, and the action cannot start with nothing selected.
- A database export writes one Extended JSON or CSV file per collection into a chosen directory, named after the collection. Excel is not offered for a whole database. Two collections whose names differ only in case, such as `Users` and `users`, get two files. A collection name too long for a file name is shortened, and imports back under the shortened name.
- The file name of a collection percent-encodes `%`, the characters `< > : " / \ | ? *`, control characters, a leading dot, a trailing dot or space, and the first letter of a Windows device name such as `CON`, `NUL` or `COM1`, so every collection name gives a file inside that directory. A database import decodes `%XX` in a file name, so an export imports back under the same collection names.
- A database duplication defaults its target name to the source name with `_copy` appended, recreates views as views, and copies each collection's indexes after its documents, each with its own options, text and geospatial index options included. An index that cannot be recreated is skipped without failing the run.
- Neither a database export nor a duplication includes the server's own `system.*` collections.
- Duplicating a database onto itself, with the same server and the same name, is refused at once. Every target collection a duplication started shows in the sidebar and on the Database Map when the run ends, also after a failure or a stop.
- Long exports and copies report progress and can be cancelled. A cancelled or failed collection export removes its incomplete file and leaves a file it was set to overwrite as it was; a cancelled copy keeps the documents already written to the target; a cancelled database export or duplication keeps the collections already finished and reports how many of how many it reached. A stop of a database export, a duplication or a database import also ends the collection in progress at once.
- Exports, imports, collection copies and data generation connect with the connection's full settings: the TLS CA file, `directConnection`, the timeout, the SSH tunnel and the X.509, Kerberos, LDAP, AWS and password sign-in. Cancel while the SSH tunnel is still connecting stops the job at once.
- Every import, export, copy, duplication and generation appears in the footer's current operations while it runs. An import, export, copy, duplication or generation is also recorded in the operation log with its outcome.

---

## 9. Schema, test data, indexes, and validation

### 9.1 Schema analysis

- Users can analyze a collection by sampling a configurable number of documents. The Schema view offers 100, 500, 1K, 5K, and 10K beside Re-analyze. An analysis reads at most 10,000 documents, also when an AI assistant asks for one with `mongodb_schema_analyze`.
- An analysis the user asks for starts at the Settings sample size, at least 100 documents.
- Analysis reports progress, can be cancelled, and persists its result. The previous schema stays on screen while a new analysis runs.
- An analysis a user asks for — from the Schema view, or from the editor strip for a collection the query references — is listed in the footer's current operations, named after its collection, with its sampling progress and a cancel action. Automatic background analysis is not listed. A disconnect, a delete, or an edit of the connection's address, login, SSH, TLS or timeout stops an analysis the same way, and it stops the automatic one too.
- Closing the tab that asked for an analysis stops it, as the footer's cancel does. A cancelled analysis is silent: no error is reported.
- Analyzing a collection with no documents reports that none were found, and the editor strip then stops offering that collection.
- Automatic analysis and its sample size can be configured globally. Automatic analysis is on by default at 50 documents, and the global size offers 50, 100, or 500.
- Automatic analysis runs in the background for the collections an active query tab references that have no schema yet, and again for one whose schema is a day old, was written to from Monghoul, or whose document count moved by a fifth. Background runs sample within a byte and time budget, run one at a time per connection, join a run already going for the collection, and back off after a failure.
- Per-connection overrides can force automatic analysis on or off and select 50, 100, or 500 documents, or inherit the global settings.
- Types are BSON type names: an Int32 and a Double are two types, and a Binary of subtype 4 is a UUID. Each type shows its share of the field's values, so a date that is often null says how often.
- Presence is counted per parent: a top-level field against the sampled documents, a field of a sub-document against the documents that have it, and a field inside an array against the array's items. It is shown as an exact count, such as 118 / 500; 499 of 500 is sparse, never rounded up.
- A field that holds more than one type of value, nulls aside, is marked "mixed types". Int32, Double and Long count as one type here, because a JavaScript client stores `10` as an Int32 and `10.5` as a Double, and Decimal128 counts apart. It is the only warning the field list shows.
- The status line says how many documents were sampled out of the collection's total, and when. It says "May have changed" when Monghoul wrote to the collection since, when its document count moved by a fifth, or when the schema is over a week old.
- Monghoul marks a stored schema as possibly changed after a query or a result edit writes to the collection, after an import into it, and after Generate Data fills it. A failed or stopped import, copy or generation marks it too, because the run may have created the collection.
- The field list can be filtered by name, dot path, type, or value, and narrowed to sparse fields, fields with mixed types, fields with values, or indexed fields. Each filter shows its count.
- Indexed fields carry an index badge naming the indexes.
- Each field row can copy its dot path, or insert it at the cursor of the query editor used last.
- Fields are listed with `_id` first and the rest by name. An empty array is counted as empty rather than as a type of its own, so the types do not depend on the order the documents came in.
- New paths stop being followed at 2,048, and the view says so, so a collection whose keys are data cannot fill the stored schema.
- The schema can be copied as JSON.
- The sidebar's schema card shows the same counts as the Schema view, from the same summary.
- A stored schema survives restarts and is shown when the Schema view is reopened without re-running it.
- Every writer of the stored schema goes through one store: the Schema view, the editor, the MCP tool and the Database Map scan. It keeps the user's rules and value edits, and it never lets an analysis that started earlier replace one that started later.

### 9.2 Values (enum detection)

- A field gets values when it holds a small, repeated set of them. The values feed query and aggregation autocomplete, the result viewer's editor, and Generate Data.
- The rules are saved with the collection and apply to every analysis, whoever starts it. They are on the Schema view's Detection rules tab.
- By default a field gets values when it has at most 20 distinct values, each seen 5 times or more on average. Nulls are not counted as values seen.
- Numbers and array items can each be included or left out; both are included by default. A string and a number with the same text are kept apart while they are counted.
- `_id` never gets values.
- The analyzer keeps at most 50 distinct values per field, with their counts, and a field with more gets none. Values longer than 200 characters are text, not a category.
- A field can be set to always or never get values. "Always" keeps every tracked value, at most 50.
- Because the counts are stored, a rule change applies to the stored sample at once, and the tab previews which fields it adds or drops before it is saved.
- Values are ranked by how often the sample saw them, with their share shown.
- Users can add a value to any field or remove one. An edit is kept through every later analysis, is marked on the field ("added by you"), and is listed on the Detection rules tab with an Undo. One reset clears the rules and the edits.
- A schema analyzed before these rules keeps its values. Its first new analysis keeps each old value the new rules do not offer as an added edit, marked "kept from an older analysis", also on a field that no longer gets values.
- Enum detection also shapes generated test data: a field with detected values is seeded to draw from that list, and a GeoJSON `coordinates` field is only generated as the right geometry when the sibling `type` field's values were detected.

### 9.3 Test data generation

- Users can generate synthetic documents from a visual field schema.
- Supported field types include strings, numbers, Booleans, dates, ObjectIds, objects, and arrays.
- Values can come from a Faker provider, literal, list, or numeric range. Range is offered for numbers only, and the range takes a minimum, a maximum, and a decimal count.
- The Faker catalog is grouped into named categories — personal names, internet and email, location and address, phone numbers, company, commerce, finance, lorem ipsum, numbers and Booleans, dates and times, database ids, random data, images, vehicles, music, system and files, and Git — each with named generators and an example value.
- Fields support null probability, nested objects, and configurable arrays. Null probability is a percentage from 0 to 100.
- An array field takes a minimum and maximum length and an element type; object elements have their own child fields, and an array element can itself be an array.
- Each field can be enabled or disabled, renamed, retyped, or deleted, and fields can be added at the top level, inside an object, or as an array's element fields. The header counts how many fields are enabled at every depth.
- The field tree is seeded from the target collection's sampled schema, with `_id` disabled by default because MongoDB fills it in. A collection with more than eight top-level fields opens with the tree collapsed.
- A tree seeded from a sampled collection keeps each field's sampled type: the element type of an array, BSON numeric types (`Long`, `Int32`, `Double`, `Decimal128`), and the real type of a field whose values are sometimes null.
- A string field's generator is chosen from the field's NAME when the name is a conventional one — among them `email`, `firstName`, `lastName`, `name`, `phone`, `avatar`, `image`, `city`, `state`, `country`, `street`, `zip` and `price`, with their common spellings. The name is matched whole and ignores case and separators, so `first_name` and `firstName` are the same field and `username` is not a first name. A name the catalog does not know keeps the type's own default, and only strings are matched at all — a number keeps its numeric range.
- Generation respects the target collection's own constraints. A field a unique index covers is generated so that no two documents in a run repeat a value, and a GeoJSON `coordinates` field is generated as the shape its own geometry requires, so a 2dsphere index accepts it: a pair for a Point, two for a LineString or MultiPoint, and a closed three-vertex ring for a Polygon or MultiPolygon. The geometry is read from the `type` field beside the coordinates, which needs enum detection to be on; a collection mixing several geometries falls back to the line shape.
- Every field of a compound unique index is generated without repeats, which is stricter than the index requires but always satisfies it.
- A run into a collection that already holds documents continues the value sequence past them rather than restarting it, so generating twice into the same collection does not collide with the first run.
- A document the target refuses for a duplicate key does not fail the run: it is skipped, and the finished run says how many were skipped and why. Any other rejection — a validation rule, a lost connection — fails the run.
- A sample document can be previewed before generation and copied. The preview shows two documents, refreshes shortly after the tree stops changing, and is regenerated rather than replayed, so re-enabling a field produces fresh values.
- A preview that fails is reported in place and the previous documents are cleared rather than left standing.
- Up to 100,000 documents can be generated in one run. Generation cannot be started with no field enabled, or with a document count outside 1–100,000.
- Generation reports progress and can be cancelled; documents already written stay in the collection. Cancel lets the batch being written finish, so the activity log names the exact number of documents written. A batch that has not finished after 3 seconds is stopped, and the log then says that more documents may have been saved.
- A Generate Data window that another window covers comes back with its count, its fields and its progress, and follows the same run.

### 9.4 Index management

- Users can create compound indexes with ordered fields and ascending or descending direction.
- Fields can be added, removed, and moved up or down; the order they are listed in is the index's key order. At least one field is required, and duplicate field names are rejected.
- Field names autocomplete from the collection's sampled schema, including nested paths, with each suggestion showing its detected types. A path that the schema does not know can still be typed.
- Index options include name, unique, sparse, partial filter and collation. A partial filter or a collation that is not valid JSON is left out of the preview and holds Create Index, and a collation must name a locale. An index offer of the Explain view for a query with a collation opens the dialog with it. With a collation, the name holds the locale, the strength and a short hash of the other fields, such as `status_1_en_2_iu9v`. An index offer opens with the name its copied command carries, and a change of the keys or the collation settings makes the name again; a space typed in the collation is no change. A made name that an index of the collection already holds gets `_2`, `_3` and so on. The preview writes the collection, the keys and the options in the shell's style, so a collection such as `orders'archive`, a dotted key such as `customer.name` and a string with a backslash show as the values the dialog sends.
- TTL, collation, text, wildcard, hidden and geospatial options are not offered by the create form, but are preserved when an index is rebuilt or copied.
- The exact MongoDB index command is previewed before creation.
- Explain recommendations can prefill the index form.
- Creating an index runs to completion before the dialog closes and reports the created index's name; a failure is reported and the form stays open.
- Creating an index on a write-protected collection asks for confirmation first.
- Index details show fields, flags, storage size, usage count, and usage tracking time, plus the TTL expiry and partial filter when the index has them.
- Usage figures come from the server and are absent on deployments that do not report them.
- Index definitions and statistics can be refreshed from the server, and the list refreshes itself after a create, drop, or rebuild.
- A create, drop or rebuild is listed in the footer's current operations while it runs, as "Create index on db.orders", "Drop index name_1 on db.orders" or "Rebuild index name_1 on db.orders". The row has no Cancel. A disconnect, a delete, or an edit of the connection stops the application waiting, and the row and the operation log entry end as cancelled. The server can still finish the write.
- Indexes can be dropped or rebuilt. Dropping always asks for confirmation; rebuilding asks only when the collection is write-protected, because a rebuild drops and recreates the index.
- A rebuild recreates the index under its own name with the options it had.

### 9.5 Collection validation

- Users can view, create, edit, and remove collection validation rules.
- Clearing the validator and saving removes the rules, and asks for the same confirmation the Remove action asks. With no rules present, an empty validator box is simply a level and action change.
- Validation level supports off, moderate, and strict, described as applying to all writes, to valid existing documents only, and disabled.
- Validation action supports error and warn — reject the write, or allow it and log.
- A JSON Schema scaffold can be inserted into the validator editor, and it is one MongoDB accepts as written.
- Invalid JSON in the validator is reported under the editor as you type and blocks saving.
- Saving closes the dialog; removing leaves it open showing the now-empty rules.
- Saving or removing rules is listed in the footer's current operations while it runs, as "Change validation rules on db.orders" or "Remove validation rules on db.orders". The row has no Cancel. A disconnect, a delete, or an edit of the connection stops the application waiting, and the row and the operation log entry end as cancelled. The server can still finish the write.
- Validation rules can also be removed from the collection's validation row in the sidebar, which asks its own confirmation.
- Where write protection covers the collection, setting or removing validation rules says so and asks for confirmation first, because a validator is a guard on the data and removing it lets every later write past it.
- Collections with validators are identified in the sidebar with their level and action.
- Refreshed validator metadata remains available for subsequent sessions.

### 9.6 Database map

- The Database Map shows a database's collections as boxes and the references between them as lines: a field in one collection that holds the `_id`, or a unique key, of documents in another.
- It opens in a tab titled `Map: <database>`, one per database: opening it again brings the open tab to the front. It opens from the database's context menu (Database Map), from a collection's context menu (Show on Database Map, which selects that collection), and from the command palette's Open Database Map, which opens the map of the active tab's database (Ctrl/Cmd+Shift+M).
- The tab has three views, Map, Collections and Findings, on the standard tab toolbar. The Findings switch shows how many findings there are.
- **Scanning.** The map comes from a scan, which the tab asks for on its first opening and never runs by itself.
  - **The offer.** When you open a MongoDB database in the sidebar that was never scanned, a tip asks "Scan shop on Prod so query results link to the documents they reference?" with "It reads a sample and writes nothing." and Scan and Not now. Scan opens the database's map in a tab behind the one you read and scans it there with the default settings; the footer's operation row opens that tab. Not now and the tip's close button ("Close and do not offer again") keep the answer for that database; a tip that closes by itself asks again next session. Nothing scans without the click, and Scan asks again first, so a tip that went stale starts nothing. No offer comes for `admin`, `config` or `local`, for a database with a relationship you added, for a deleted map, or for a database row the sidebar reopened at startup; closing that row and opening it again offers. The offer follows the Tips switch and has its own switch, Offer to scan databases, in the App Menu's preferences, which is greyed out while tips are off. MongoDB's first-run screen starts with "A scan lets query results link to the documents they reference."
  - A scan reads a sample of every collection, finds the fields that point at other collections, and looks a few sampled values up in the target to check each one. It writes nothing to the database.
  - Its settings: documents per collection (50 to 1,000), a time limit for the whole scan (1, 2, 5 or 10 minutes, or No limit, which runs it to the end unless it is stopped; each command keeps its 3-second limit either way), and whether to check references against the data. Without the check, references are judged by name and type only.
  - The first-run screen shows the three settings. After the first scan, a button beside Scan states the time limit and the sample size ("2 min, 100 documents"), with "Next:" before them while a scan runs, and its menu changes them, and the check against the data, for the next Scan or Resume. With the check off the button says "no data check". On a PostgreSQL, ClickHouse or SQLite map the sample size is the values checked per line ("2 min, 100 values"), and there is no check to turn off. A map tab opens with the settings of the database's last full scan, also after a restart, and a Resume keeps the settings it ran with. A retry of one collection or one line does not change them. Scan and Resume wait until the tab has read them. When the map cannot be read, the tab says why and offers Retry, and Scan stays on with the default settings. On a narrow tab the button keeps its icon and drops its words first.
  - Its limits, which the first-run screen states: one command at a time, each with a 3-second server time limit; at most 32 MB sampled per collection, so large documents mean fewer are sampled; at most 32 values looked up per candidate and 2,000 per scan; at most 256 fields checked per collection.
  - Nested fields count like top-level ones: a field inside an embedded document or an array of documents is read by its dotted path (`items.productId`). A field that cannot be a reference, such as a date, a flag, or a string or number with no name, DBRef or `$lookup` behind it, is not counted.
  - The 256 are the likeliest references: fields a DBRef, a `$lookup` or the GridFS rule points at, then fields whose name names a collection, then ObjectId and UUID fields to be found by their values. A collection with more says so in the scan's gaps, with how many it has; it is still scanned and is not marked unknown. The sample itself follows up to 2,048 distinct fields a collection, a guard against keys that are data, and a collection with more says that too.
  - The 2,000 values a scan may look up go to the likeliest references first. A field found by its values alone is probed against every collection that could hold it, so it is looked up only while half of the 2,000 are left, and one wide collection cannot spend what the named references of the others need. A check the budget leaves undone keeps what an earlier scan found, as a check that does not answer does.
  - It reads with the connection's own read preference.
  - Views are read from their definitions and never sampled. GridFS chunks are not sampled; their `files_id` reference to the files collection is known by convention.
  - While the scan runs, a band under the toolbar shows it in every view, whatever is selected: the collections done of the total, what it reads now ("Sampling orders · 40 of 100 documents"), the references found so far, the seconds the scan has run so far and about how many are left, over a bar of the collections done. The rail marks each collection as done, being read, waiting (dimmed) or unknown, and the collection being read pulses on the map. Until the scan finds its first reference, the middle of the map shows every collection with where it stands. The tab's entry in the tab strip shows a spinner for as long as the scan runs, whichever tab is active.
  - The scan is listed in the footer's current operations with its progress, and its Cancel stops it. Closing the tab stops it the same way. Saving a new address, login, SSH, TLS or timeout for the connection stops it the same way. Stop, however it is reached, keeps everything already found, and the tab's button then reads Resume scan, which continues from the first unfinished collection, with the new settings. A resumed scan does not read the size and indexes of a collection again when an earlier run read them, so each Resume gets further, and its time counts only the runs, not the time between them.
  - Delete map, at the bottom of the inspector's Last scan, deletes the database's scans with their history, the references they found and the findings. The database itself does not change. Its dialog offers Keep your decisions, ticked by default: the references a person or an assistant added, confirmed or dismissed, and the hidden findings. The next scan uses them again. With nothing kept, the tab opens on the first-run screen and its settings again. The map is not deleted while a scan of the database runs.
  - A collection that does not answer within the time limit, or that the login may not read, is marked unknown, never "no references". What an earlier scan found about it is kept.
  - A scan that sampled more documents than a collection's stored schema was built from replaces that schema, so autocomplete and the schema view get the larger sample.
  - A scan that cannot start says so in the server's words, names the command it refused, and says which privileges the map needs (the `read` role).
  - No sampled value is stored. A stopped scan keeps only the list of collections it finished.
- **How a reference is judged.** Each reference has a tier and a score out of 100, and the evidence behind it, each line saying how much was looked at: how many sampled values the target holds, whether the field's name names the target collection, whether both sides have the same type, whether a saved query, the query history or a view joins the two with `$lookup`, whether a DBRef names the collection, and whether the field is indexed.
  - A name names a collection by a reference suffix (`customerId`, `items.productId`, `tagIds`, `couponCode` for `coupons.code`), or, in an embedded reference, by the key above its id (`customer._id` and `author.id` name `customers` and `authors`, `product.sku` names `products.sku`). `parentId` and `parent._id` point into their own collection. A top-level `_id` or `id` is the document's own.
  - **Verified** (a solid line) needs at least 20 values looked up, 90% of them found, no other collection holding most of them, and evidence other than the values: a name, a DBRef or a `$lookup`. A target with fewer than 20 documents needs every one of them looked up instead. A reference to a field other than `_id` also needs a `$lookup` that names it.
  - **Likely** (a dashed line) is a reference with good but incomplete evidence. A reference found by its values alone is at most Likely, whatever its type, because ids 1..N match any collection that also counts from 1.
  - **Possible** references are hidden unless the Show menu asks for them.
  - Only ObjectId and UUID fields are checked against collections their name does not point at.
  - A Likely reference says why it is not Verified.
  - A Likely reference that is the only candidate for its field links in a query result before anyone confirms it, as an unconfirmed link (§5.3). An assistant's reference and a ClickHouse line do not.
- **The map.** Each collection box lists its fields from the stored schema: `_id` first, then the reference fields, then the rest, with nested fields indented under their array or object. Arrays read `T[]`, a field with more than one type reads `mixed`, Int32, Double and Long together read `number`, and an optional field ends in `?`. Type names use the schema view's type colours.
  - A box shows nine fields and a "more fields" row that expands it; an expanded box can be folded again.
  - Keys shows only `_id` and the reference fields. All fields is the default.
  - A field with a finding (see Findings below) carries a warning triangle, and its tooltip names the finding. A hidden finding marks nothing.
  - The layout places a collection to the left of the collections it references. Collections joined by references form a group, each group is laid out on its own, and the groups sit in rows, so a database of many small groups is wider than tall rather than three long columns. A column taller than 1,320 px wraps into another column beside it. The exported image uses the same layout.
  - The map pans by dragging and zooms with the mouse wheel, a pinch or its zoom buttons, from 5% to 200%; Fit fits it again. It fits itself until the user moves it, so a first scan is watched whole as boxes arrive, and afterwards it stays where the user left it, across a rescan and a switch to another view and back. A map of more than 24 boxes has a minimap, which can be dragged and zoomed too. Below 45% a box shows its name in large type in place of its fields, which would be too small to read.
  - A click selects and moves nothing. A selected collection keeps itself and its neighbours at full strength and dims the rest; a selected reference keeps its two ends and marks both fields. The pointer over a box or a line emphasises its lines. A double-click on a collection's name brings it and its neighbours into view, and a click on the empty map clears the selection.
  - The rail beside the map lists the connected collections with their reference counts, and the ones with no references, and filters by name. Picking one selects it and brings it and its neighbours into view. The rail and the map mark the same selection: the selected collection's row carries a primary edge and its box a ring, a selected reference marks both its collections in the rail, and a selection made on the map scrolls the rail to it.
  - The whole map is drawn, whatever its size. The collection inspector's Show only its neighbours narrows it to that collection and its neighbours, one or two hops out, and Show the whole map widens it again. A pick in the rail outside the neighbourhood widens it too.
  - Below 640px wide, the tab shows the references as a list, and a pick opens its evidence.
- **The inspector** shows the selection: a reference's tier, score, evidence, shape (many to one, many to many, or a self-reference) and the `$lookup` stage that follows it, which can be copied or opened in a query tab; or a collection's size, its references in and out, and actions to show only its neighbours, query it, open its schema, or scan it alone. With nothing selected it shows the scan: while it runs, what it reads now, what it found, its budget and its gaps; afterwards what it found and what it could not learn, with a retry at 20 documents for a collection that did not answer.
- **Verdicts.** A reference can be confirmed or dismissed, and a verdict survives every rescan. The inspector says who gave it: "you", or an assistant over MCP by the name its client gives. A relationship an assistant added shows that name and its note, counts as Likely until the user confirms it, and offers Confirm, Remove and a way to AI activity, where the call is listed. A dismissal can be undone from the collection it came from, and a dismissed reference can be restored from Show › Dismissed. Add relationship records a reference the scan did not find; it is checked once when it is added and is kept as confirmed, and a message after the save says what the check found. When exactly one collection fits the chosen field's name, it is filled in as the target. It also opens from a result's context menu (§5.3). Its four lists, the two collections and their fields, each take a search. A reference whose collection is dropped is hidden and keeps its verdict. If a Dismiss, its Undo or a Remove is not saved, a message says so, the map withdraws the Undo it offered, and the selection goes back.
- **Generated code.** A query or `$lookup` the map opens names each collection and field exactly as it is, whatever characters the name holds.
- **The Collections view** lists every collection with its documents, average size, data size, indexes, index size, fields, references in and out, findings and how much of it was sampled, largest first. For a collection the scan has not read, the sizes are the ones Calculate Size last stored, when it was run. Selecting one shows its fields and types, with a way back to it on the map.
- **Export.** The toolbar's Export menu writes the map out in four forms. Every one carries every field of every collection it draws, and the relationships the map shows by default.
  - **Image…** opens a dialog: the whole map, the current view (what the tab draws now: its fields, its open boxes, its Show choice and its narrowing), or the selected collection and its neighbours, whose name the hint under the choice gives; Keys or All fields, optionally every field with no "more fields" rows; types in their colours or none; a title (the database, the connection and the date), the legend, the Likely lines and the finding marks, each optional. The colours come from any theme, built-in or custom, and the dialog starts on Monghoul Light, because a light image reads best in a document. It saves a PNG at 1×, 2× or 3×, or an SVG, and its preview is the saved image itself.
  - **Mermaid diagram…** saves an `erDiagram` with each collection's fields and types, `_id` marked PK and reference fields FK, and one line per reference: solid for Verified and Confirmed, dotted for Likely, many for an array. Mermaid allows only word characters in names, so a dot in a path is written `_` and the path is kept in the attribute's comment. **Copy as Mermaid** puts the same text on the clipboard.
  - **Markdown data dictionary…** saves one section per collection: its size, a table of its fields with types, optional fields and what each reference points at, and the references that point at it.
  - **References as JSON…** saves each reference with its tier, score, verdict, origin, the values checked and the `$lookup` stage that follows it.
- **The Findings view** lists what the last scan's sample showed, in two groups. Severity is marked once, on the group.
  - **Needs attention:** a reference whose field no index leads with; a field with more than one type of value, counting every number type as one and a null as no type; and 24-character hex strings in a field that holds ObjectIds, or whose name points at a collection with ObjectId ids.
  - **Worth knowing:** a reference with checked values that match nothing; field names that differ only by case under one parent; a sampled document of 8 MB or more; an array whose longest is at least 100 elements and ten times the median; and an index `$indexStats` reports no operation on after seven days of counting, on the member the scan read. The last needs a privilege the `read` role does not have, and without it the finding is left out.
  - Each finding says how much it looked at ("4 of 100 sampled documents", "1 of 32 checked values"), and none is a claim about the whole collection.
  - Each ends in an action the app already has: Create index… with the field filled in, a query tab with the query written (the documents of the other types, the hex strings, the unmatched references, the other spellings, the largest documents), or the collection in the tree. Nothing runs until the user runs it. A query the map writes carries `.limit(100)`, and one with a `$lookup` starts with `{ $limit: 100 }`, so the lookup runs for those documents only.
  - A Kind menu filters the list. A finding can be hidden; a hidden finding stays hidden across scans, is listed under "N hidden", and can be shown again.
  - **Newly seen since the last scan.** The map keeps the fields of each finished scan: per collection, how many documents were sampled and, per field, how many held it and each type. No value is kept. It keeps the ten newest scans of a database, the oldest going first.
    - The third group lists what the newest scan shows that an earlier one did not: a new collection, a newly seen field, and a newly seen type in a field, each with the counts of both samples ("In 4 of 100 sampled orders. None of the 100 sampled on 21 Sep had it."). A field the newer sample missed is not reported as gone, because a sample that misses a rare field says nothing.
    - The group compares with the scan before the newest, and a menu in its heading picks an older one.
    - A newly seen field or type offers a query tab on its documents.
    - With one scan kept, the group says the next scan is compared with this one.

---

## 10. Database and collection administration

- Users can create databases and collections. Creating a database also creates its first collection, named `_init` when no name is given.
- Database names accept letters, numbers, underscores, and hyphens; collection names also accept dots. Surrounding whitespace in a new name is trimmed rather than rejected. A name that still breaks the rule after trimming is refused with a message naming the allowed characters.
- Creating a database or a collection inside write-protected scope asks for confirmation first, under the same labelled strip naming the connection, the database and the collection. Declining creates nothing. A database is asked about by the collection it creates, not by its own name, because a new database is in no protection list and creating one destroys nothing.
- Databases and collections can be renamed, cleared, or dropped as applicable. Clearing empties a collection; databases are dropped whole.
- Renaming is refused when the new name is already taken — by another database on the connection, or by another collection in the same database. The refusal comes before any work starts, so the dialog stays open with the name to correct.
- Clearing a collection reports how many documents were deleted.
- Databases and collections can be copied.
- A database rename preserves each collection's documents, indexes, validator, and creation options, and recreates views as views. A duplication does the same. Neither carries the server's own `system.*` collections, and neither does a database export.
- A database rename copies every collection to the new name and then drops the source, so its confirmation says so and the source is what write protection is asked about.
- A database rename reports progress and can be cancelled. It appears in the footer's current operations while it runs, named after the source database, and the dialog names the collection being copied.
- Cancelling a database rename stops before the source is dropped, so the original database is left untouched. The collections already copied stay under the new name, which the dialog says before the rename starts, and the run is recorded as cancelled.
- Database and collection sizes are calculated on demand from the connection menu; the action reads "Calculate Size" until figures exist and "Recalculate Size" afterwards, and it can be cancelled while it runs. A disconnect, a delete, or an edit of the connection's address, login, SSH, TLS or timeout stops it too.
- Database statistics include data, storage, and index size.
- Collection statistics include document count, average document size, data size, storage size, index count, and index size.
- Statistics are stored per database and collection, survive restarts, and are shown — with the time they were taken — in the sidebar's hover preview alongside the collection's schema, index count and validation state.
- Statistics for a collection the server no longer has come back as zeroes rather than an error.
- The database list, a database's collection list, and a collection's index list can each be refreshed from the server on demand, and each refresh is cancellable.
- Destructive administration actions require explicit confirmation and honor connection protection rules. On a protected target the confirmation says so, and the action is refused outright if it arrives without that confirmation.
- Every confirmation names the connection, database and collection it is about, and every drop and clear says it cannot be undone.
- A create, rename, drop or clear is recorded in the operation log with its outcome, and the sidebar tree is re-read before its result is announced.
- While it runs, each of these writes is listed in the footer's current operations: for example "Drop collection db.orders", "Clear collection db.orders", "Rename collection db.orders", "Create collection db.orders", "Create database db" and "Drop database db". The row has no Cancel. A disconnect, a delete, or an edit of the connection's address, login, SSH, TLS or timeout stops the application waiting. The row and the operation log entry then end as cancelled, and the server can still finish the write.

---

## 11. User and role management

- MongoDB users and roles can be managed in a connection-scoped workspace, opened as a tab from a connection's context menu ("Manage Users") and titled `Users: <connection>`. Each invocation opens another tab; tabs are not reused.
- Both lists are ordered by database and then by name, so refreshing never reshuffles them. The two server commands behind them promise no order of their own.
- The workspace has two views, Users and Roles, chosen with a segmented switch. Each view has its own filter box, and both — along with the chosen view — survive moving the tab between panels. Switching away from the tab stops its polling and returns to the same state.
- The Roles view fetches nothing until it is opened for the first time.
- A Refresh control reloads the capability probe, the active view's list, and the open role detail.
- Self-managed deployments use the connected MongoDB account's effective permissions.
- Atlas deployments can be connected to Atlas credentials and managed through the same workspace. Either kind Atlas offers works:
  - A **project API key** (public and private key).
  - A **service account** (client ID and secret), which Atlas authenticates with OAuth2. Its secret expires on an interval chosen when it is created; the credential dialog shows the expiry date and warns within 30 days of it, when Atlas reports one. Once the secret has expired, the dialog says so.
- The credential is stored as §1.5 says, and it can be disconnected at any time. Switching a connection from one kind to the other removes the credential it replaces.
- The workspace adapts to the available access:
  - Full administration.
  - View only for the current user.
  - Atlas read-only until Atlas credentials are connected, which shows the connected account alone and offers to connect them.
  - Atlas managed.
  - Full operation on deployments without access control, with a warning.
- Any mode other than full administration is shown as a short chip in the toolbar — `read-only · self`, `read-only · atlas`, or `no auth` — whose tooltip carries the full explanation. Full administration shows no chip.
- An Atlas-managed connection shows an `atlas` chip naming the resolved cluster; clicking it reopens the Atlas credential dialog. An Atlas read-only connection shows a "Connect Atlas API keys" button instead.
- View-only mode lists the connected account alone and never asks the server for the full list. Deletion is unavailable, and the only editable row is the connected identity itself.
- The Roles view in a mode that cannot enumerate says browsing roles requires user-administration privileges rather than showing an empty table.
- User capabilities include list, filter, create, edit roles, change password, and delete.
- The users table shows each user as `name@database`, with the authentication database dimmed; its assigned roles as chips, with roles from another database marked `role@database` and any beyond the first four collapsed into a `+N` chip; and its authentication mechanisms, shown as `external` for `$external` users and as `—` when none are reported.
- Row actions are reached from a kebab button or a right-click menu, and only the ones the current access allows are offered: Edit Roles, Change Password, Delete User.
- Supported user identities include normal authentication databases and external authentication.
- An `$external` user is never offered Change Password, in any mode: those credentials live in x.509, LDAP or Kerberos rather than in MongoDB. The server refuses a password change for one regardless of where it is requested.
- The roles table shows the role name, whether it is built-in or custom, its database, and how many roles it inherits directly.
- Password users can generate and reveal a secure password. Generating fills the field with a 20-character password from an alphabet with no ambiguous characters, and reveals it.
- A typed password containing `: / ? # [ ] @` is flagged, because those characters must be percent-encoded in a connection string.
- Role assignment distinguishes built-in and custom roles and shows cross-database scope. The picker is searchable, excludes roles already assigned, and says so when every role is assigned.
- Editing a user's roles shows the pending change as `+role@db` / `−role@db` badges before it is saved.
- A username and its authentication database are set at creation and cannot be changed afterwards; both fields are locked in the edit and password forms.
- Creating a user requires a username and, unless the authentication database is `$external`, a password. Editing a user can leave the password blank to keep the current one.
- Role and privilege changes are applied as incremental grants and revocations rather than by rewriting the whole list, so an unrelated role or action set by another client is not lost.
- Deleting the last user administrator warns that it appears to be the last one, and proceeds only if confirmed. When the account cannot make that determination — it cannot read the target user or list the others — it says so and asks for the same confirmation rather than proceeding silently.
- The last-administrator check runs both in the workspace, against the list on screen, and on the server; the server's verdict is offered as a second confirmation carrying its own wording, and declining it leaves the user in place.
- Deleting a custom role warns that it will be revoked from every user and role that references it.
- Custom roles support resource-scoped privileges, grouped action selection, and inherited roles.
- A privilege row targets a database and collection (a blank collection means every collection), the whole cluster, or `anyResource`; the last two are marked as admin-scoped and powerful, and selecting either shows a warning.
- Actions are chosen from a grouped, collapsed-by-default checklist with select-all per group. A privilege row with no actions selected is not sent.
- A role on a database other than `admin` says on screen that it can only grant privileges on that database and inherit roles from it.
- Saving a role with an invalid cross-database or cluster privilege scope is refused, with a message naming the offending scope. The refusal applies on Atlas-managed connections too, before the request reaches Atlas.
- Built-in roles are read-only; custom roles can be created, edited, and deleted.
- A role's name and database are fixed once created and are locked when editing it.
- The Create User and Create Role forms show the equivalent `mongosh` command live, collapsed, and copyable. The password is `passwordPrompt()` rather than the typed value, so nothing secret reaches the clipboard. Not shown for edits (a different command), and not shown on Atlas-managed connections, which create both users and custom roles through the Atlas Admin API and do not permit the shell equivalents.
- Selecting a role opens a detail pane: its effective (flattened) privileges with each action marked as granted directly or inherited, the roles it inherits from, and the reverse lookup of which users and roles hold it. The whole row is the target, from a click or from Enter and Space. Selecting the same role again closes the pane, and it closes itself if the role is deleted.
- The detail pane stays open while the role filter box is typed in, and reports how many actions the role grants in total and how many of those are inherited.
- Each section of the pane waits for its own read. The roles it inherits from come with the list entry and draw immediately; the privileges and the reverse lookup fill in as their answers arrive.
- The reverse lookup covers direct references only — a role reached through another role's inheritance is not listed — and the users half is omitted when the account may not enumerate users. A failure to read it leaves the privileges the user can see on screen rather than blanking the pane.
- On an Atlas-managed connection the user form adds Atlas's own fields: a description, a temporary-user expiry date, and **scopes** — the clusters, data lakes or streams the user may reach. Leaving scopes empty means every cluster in the project, which is Atlas's own default; clearing them on an existing user restores that.
- Each scope is a type (Cluster, Data lake, Stream) and a name; the connection's own cluster is offered as the placeholder. A scope row left blank is ignored rather than reported as an error.
- On an Atlas-managed connection the custom-role form offers only the actions Atlas can grant (its action set is a subset of self-hosted MongoDB's) and does not offer `anyResource`, which Atlas cannot grant at all.
- Atlas custom roles are project-scoped and are shown against the `admin` database so that the `<database>.<role>` identity reads the same everywhere. Atlas reports no authentication mechanisms for its database users, and authentication restrictions cannot be set on an Atlas custom role.
- On an Atlas-managed connection the users list covers every database user in the project, regardless of which database the connection authenticates against.
- A user-management tab that cannot load says so and offers a retry. A tab whose own record failed to load recovers through the same retry.
- A failure to read roles is reported only while the Roles view is open; a failure to read the capability is reported on both views and takes precedence over the others.
- Every user and role mutation is recorded in operation logs; passwords are never logged.
- While a user or role write runs, it is listed in the footer's current operations, titled for example "Create user admin.alice" or "Drop role app.reporting". The row has no Cancel. A disconnect, a delete, or an edit of the connection's address, login, SSH, TLS or timeout stops the application waiting. The row and the operation log entry then end as cancelled, and the write answers "Monghoul stopped waiting for this change because the connection closed or changed. The server may still finish it." The server can still finish the write. Setting a user's roles, a role's privileges or a role's inherited roles sends several commands; stopped after the first of them, it answers "Monghoul stopped part way through this change because the connection closed or changed. It may be partly applied; check it and run it again."

---

## 12. Cluster monitoring

- Each connection can open a live Cluster Monitor tab, from the connection's context menu ("Cluster Monitor"), titled `Monitor: <connection>`. Each invocation opens another tab. This section describes MongoDB's monitor. PostgreSQL's and ClickHouse's are in §21.12, and Redis's in §23.7. SQLite has none.
- Monitoring displays host, MongoDB version, storage engine, process uptime, and replica-set identity.
- The tab has two views, Metrics and Operations.
- Users can select a refresh interval of 1, 2, 5, 10, 30, or 60 seconds and pause or resume monitoring. The default is 5 seconds; the chosen interval is remembered for the next time that tab is opened.
- A status indicator reads Live, Paused, or Error, and shows how long the tab has been monitoring. That elapsed time excludes paused periods and survives switching away from the tab and back.
- Pausing freezes what is on screen — the last sample, or the error panel — rather than clearing it. Resuming fetches immediately and then resumes the cadence.
- Metrics cover:
  - Connections: current, available, total created since server start, and a usage bar.
  - Operations per second: query, insert, update, delete, command, and getmore.
  - Memory: physical (resident) and virtual, in MB.
  - WiredTiger cache: used against configured size with a fill bar, dirty bytes, pages read and written per second, and read/write concurrency tickets in use against total. The ticket section is shown only when the server reports tickets — MongoDB moved them in 7.0, and a server that does not publish them shows no bars rather than empty ones. The whole card is absent when the server reports no WiredTiger cache.
  - Network: bytes in and out per second, requests per second, and cumulative totals.
  - Global lock: active read and write clients, and queued readers and writers.
  - Documents per second: returned, inserted, updated, deleted, plus cumulative totals returned and inserted.
  - Cursors: open, no-timeout, and cumulative timed out.
  - Scan efficiency: keys and documents scanned per second, and a scan-to-return ratio flagged as high above 10× — shown only while documents are being returned.
  - Replica-set member health, latency, and lag, one entry per member, marked with its state and which member is this connection. The card is absent on a deployment that reports no replica-set status.
- Rates are computed from the change between two consecutive samples, so every rate reads zero until a second sample lands.
- A health panel rates cache use, connection use, replica lag, lock queue, and active operations as healthy, warning, or critical. It opens with a headline ("No issues detected", "1 warning", "2 critical, 1 warning"). A healthy check is plain text; only a warning or a critical check takes a colour. The worst check is explained in one sentence, for example "The WiredTiger cache is 76% full, above the 75% warning level", with a Show link that scrolls to the card behind it and moves focus to the card's heading; that card's edge takes the same colour. The replica-lag entry appears only on a deployment that reports replication. A screen reader hears the headline and the worst check when they change, not every new value.
- Metrics with history include short trend lines and time-aware hover values. History holds the last 30 samples, and a repeated sample is not recorded twice. A trend places its samples by time, so a pause or a failed poll shows as a break in the line rather than a slope, and a change of interval is not a break. A screen reader hears each trend's span, latest value, low and high.
- Trends above the cards chart four numbers over the last 1, 5 or 15 minutes (5 by default): for MongoDB the operations per second (commands, reads, writes), the open connections, the WiredTiger cache with its 80% eviction line, and the network. Each chart has an axis, a legend with the latest values and a readout of any sample under the pointer. A chart is one keyboard stop: the arrow keys move the readout from sample to sample, and Home, End and Escape work as expected. A chart with nothing to show, such as the cache on a server without WiredTiger, is left out.
- The Operations view includes Live, History, and Profiler modes.
- Switching back to Metrics discards the Operations view's filters, sort, expansion, and its whole history buffer; they start empty on the next visit.
- Live mode lists the operations running right now, at most 500 of them, with a duration filter (All, over 100 ms, 1 s, 5 s, 30 s, 60 s) applied by the server, a free-text search over namespace, client, application name and operation type, and sortable columns for collection, duration, and plan.
- A "User ops" switch hides MongoDB's own internal work — replication, heartbeats, and the `local` and `config` namespaces. Monghoul's own monitoring traffic is always excluded, whichever way the switch is set.
- Rows are tinted by duration and marked when they are waiting for a lock or using a full collection scan; a newly appeared operation is highlighted briefly. Clicking a namespace filters to it, and clicking it again clears the filter.
- Expanding a row shows the operation id, type, collection, client, application, yield count, lock state, and its command as formatted JSON. On a panel 1100 px wide or more, the chosen operation's details show in a panel beside the table instead of under its row, with a Close button, and the panel says when the operation has left the list.
- A summary bar above the live and history tables reports the number of operations, how many are doing collection scans, how many are waiting for a lock, and the longest running duration. In Live mode those counts describe the unfiltered list; in History they describe the filtered one.
- Killing an operation takes two clicks: the first arms the row's button, which reads "Confirm?" and disarms itself after three seconds; the second sends the kill and refreshes the list. Arming a different row moves the arm.
- On a write-protected connection, a kill of an operation in protected scope asks for the protected confirmation after the second click, and is refused without it.
- History retains up to 200 operations of one second or longer and distinguishes running from completed work, showing when each finished. It records for as long as the Operations view stays open, and its size is shown on the History button.
- Profiler mode sets a database's profiling level to off, slow-only, or all, reports the slow-operation threshold in effect, and supports filtering, sorting, collection summaries, command details, and JSON/CSV export.
- On a write-protected connection, changing the profiling level of a database in protected scope asks for the protected confirmation first, as `db.setProfilingLevel()` in a query tab does, and is refused without it. Cancelling keeps the level.
- Profiler mode shows the 200 most recent profiled operations for the selected database.
- The profiler's database picker lists the deployment's user databases; `admin`, `local` and `config` are not offered. The first is selected automatically, and the choice is kept when the mode is left and re-entered.
- Profiler rows carry the operation, collection, duration, plan, documents examined against documents returned, and the time it ran; the ratio is flagged when the query examined more than ten documents per document returned. Expanding one adds client, application, user, index entries checked, response size, and the command as formatted JSON.
- On a narrow panel each row of the Live, History and Profiler lists shows as two short lines: the operation and the collection, then the duration and the time it ran, or its status in History. The other columns are left out, so nothing scrolls sideways, and a click opens the same details. A live row keeps its Kill (Cancel and the Terminate menu for PostgreSQL), with the same confirm. A collection scan keeps its COLLSCAN mark. The count above the list says the order, such as "12 ops, by Duration", a small menu there changes the column, and its arrow reverses the order. At a narrow width and a large app font the count and the order wrap onto two lines.
- A collapsible "Slowest collections" summary ranks the top ten collections by total time spent, marks those doing collection scans, and filters the table when one is clicked. It appears only when more than one collection is represented.
- With profiling switched off, the profiler says it is showing historical data rather than presenting an empty result as a failure.
- Profiler rows can be exported as JSON or CSV; the export writes exactly the rows the current filter shows, as of the moment the format was chosen, and the export control is unavailable while there are none.
- Permission errors explain the required MongoDB privileges — the `clusterMonitor` role or `inprog` privilege to list operations, `killop` to end one, `dbAdmin` for the profiler switch, `listDatabases` for the database list, and read access to `system.profile` for profiler data. Where a control cannot work at all it says so in place, such as "No dbAdmin access" beside the profiler switch.
- Both the metrics poll and the operations poll skip their turn while the window is hidden and resume when it is shown again. They keep running while another tab is active, so the graphs have no gap when the user comes back, and the monitor's tab keeps its spinner.
- A read that started before an edit of the connection's address, login, SSH, TLS or timeout reads the connection again and answers from the new settings.
- Monitoring stops after an error and resumes only after the user retries. A failed read is not retried automatically, and the error panel names what the server said, falling back to an explanation that the `clusterMonitor` role may be required.

---

## 13. Themes and interface customization

### 13.1 Themes

- Monghoul includes twelve themes:
  - Monghoul Dark.
  - Monghoul Light.
  - Midnight Ocean.
  - Rose Pine.
  - Nord Aurora.
  - Ember Glow.
  - Catppuccin Mocha.
  - Sandstone.
  - Arctic Light.
  - Plum Mist.
  - Ink.
  - Paper.
- On first launch the app picks Monghoul Dark or Monghoul Light to match the operating system's appearance and records that as the chosen theme. It does not follow later changes to the system appearance, and there is no "system" entry in the theme picker.
- The status bar's theme control lists the built-in themes and the custom ones separately, shows a color preview of each, marks the active one, and opens the theme editor. If the theme list cannot be read, it still offers every built-in theme and the editor rather than an empty menu.
- A theme that fails to apply falls back to Monghoul Dark, and an error says that it failed and why. A stored theme that no longer exists — a custom theme deleted from another window — falls back to the light or dark default matching the system appearance.
- Every theme meets WCAG AA contrast for text (4.5:1) and for non-text indicators such as chart series (3:1), on every surface the app paints that colour on. Chart series are additionally guaranteed to be distinguishable from one another within a theme.
- A value's colour is text too. Each type's colour, which SQL values share with MongoDB's, reads at 4.5:1 on the result grid's plain, alternate and hovered rows, and the JSON view's colours on its rows. Rose Pine and Catppuccin Mocha are the exception: they port a published palette and keep its colours, so a few of their value colours, such as null, are fainter.
- The query editor's own colours are covered too, against the editor's background rather than the app's. A comment is held to the text floor like any other prose, and it stays the quietest colour in the editor rather than becoming as loud as code.
- That guarantee covers a custom theme as well as a built-in one. A derived colour is fitted to the floor rather than used as picked: a brand, status or semantic colour that already clears it is left exactly as given, and one that does not is moved in lightness only, keeping its hue and saturation, and only as far as the floor requires.
- The two Monghoul themes are fitted rather than hand-picked. Each group holds one saturation and one target contrast — chart series at 6:1, BSON type labels and JSON syntax above the text floor — so no single colour in a dense view carries more weight than its neighbours.
- Theme colors cover a brand accent used for highlights, distinct from both the primary action color and the status colors.
- Search matches have their own theme color, distinct from both the selection color and the warning color, so a match inside a selected row stays readable and a match is not drawn as if something were wrong. Every surface that highlights a search term uses it — the connection tree, the command palette, the logs modal, and the table and tree result views. A theme that does not set it draws matches in its own warning color.
- Newly installed system fonts are offered without restarting the app.
- Users can create a custom theme from one brand color. The New theme form asks for the brand first, with ten brand swatches under it and a Surprise me button. Surprise me draws a random brand, style, accent and surface, and it keeps the base and the high-contrast choice.
- The form offers four bases: Light, Dim, Dark and Black. Each base solves the background to one depth, so a yellow brand and a blue brand get equally dark grounds. The base starts from the system appearance.
- Generation offers five styles, shown as tiles. Each tile paints the theme in that style from the current brand, so a style is chosen by eye. The styles are Balanced (the default register), Vibrant (clear color on quiet surfaces), Soft (dusty accents and gentle layers), Tonal (the whole workspace leans into the brand, with a turned companion color), and Mono (greys everywhere color does not act or warn). Every style holds the same contrast floors through the same solver.
- High contrast raises the text tiers, the brand, the status colors, the BSON type labels and the JSON syntax colors to at least 7:1 on the two main surfaces. The tertiary surface keeps 4.5:1.
- More options holds three colors, and each one stays on Auto until it is picked:
  - Accent: Auto, Analogous, Complementary, Triadic, or a custom color. It paints the accent that alert titles and highlights use. It never changes the button hover color.
  - Surfaces: Brand tint, Warm, Cool, Neutral grey, or a custom background. A custom background moves the base to the one it belongs to, so the Base control and the editor always agree with it. Choosing Custom colour keeps the surfaces' tint, so the theme does not change until the color is edited, and choosing any other surface option returns to an automatic background.
  - Text: solved for contrast against the background, or a custom color for the main text.
- A custom background that cannot carry readable text, such as a mid grey, is moved to the nearest lightness that can. The move keeps its hue and its side of light and dark, and a background on which every color already holds is not moved at all. The Base control follows the background.
- A grey brand gives neutral surfaces and neutral text, because a grey has no hue to tint them with.
- Every picked color has a line under its field that says what it is for. When the color had to move to stay readable, the line says so and names the color it is shown as. This covers the brand, a custom accent, a custom background and custom text.
- Every generated theme holds its three text tiers to 4.5:1 on all three surfaces. It writes its own editor syntax colors from the same fitted colors, and reads the editor's light or dark base from its background.
- The style, accent, surface and high-contrast choices ride on the theme's palette, so Regenerate keeps them. The Regenerate section also offers High contrast, and it regenerates the editor's colors with the rest of the theme.
- The New theme form paints the whole application with the theme it would generate while its choices are made. A Live preview checkbox in the form turns that off and on; it starts on. Nothing is saved while it paints, and unchecking it, closing the form, applying a theme from the library or closing the editor puts the active theme back. Applying a theme from the library also clears the checkbox, because an applied theme and a preview are two claims on the same colors.
- Going back to the library keeps the New theme form as it was left, expanded and with every choice, until the editor is closed.
- A custom theme can also start from any existing theme, built-in or custom.
- Custom themes cover application colors, semantic states, interaction states, value types, typography, editor syntax, result views, and index badges.
- Editable colors are grouped as Core, Surfaces, Borders, Status, Interaction, and Type Colors (each row names the value types it paints), alongside typography — application font and size, editor font and size — and a palette section that regenerates the whole theme from its brand, secondary brand, background and foreground colors.
- The theme editor opens as a library. Clicking a theme applies it and stays in the list, and a toast says which theme was applied, with an Undo that puts the previous theme back. The toast stays until you use Undo, dismiss it or apply another theme, and Alt+Z runs its Undo. The Undo ends when a theme is opened for editing, and does nothing once another theme was applied, in any window, or the previous theme was deleted; each theme's own menu offers Customize a copy (Edit, on a custom theme), Duplicate and Export, and a custom theme adds Delete. The New theme form sits behind a New theme button.
- Customizing a built-in theme opens a copy named after it, under a notice that saving creates a new custom theme. The save button reads Create & apply for a new draft and Save & apply for an existing custom theme; both activate what they saved.
- An Adjust section changes the whole theme at once, with hue, saturation, contrast and lightness sliders. A hue or saturation move is re-fitted so every color keeps the contrast it had; the contrast and lightness sliders show a live warning instead when text falls under the 4.5:1 floor. Slider results save as ordinary colors, so an exported theme stays plain JSON.
- The editor keeps an undo history. Every edit or slider drag is one step, on its own buttons and on Ctrl+Z and Ctrl+Shift+Z, and a hold-to-compare control paints the pre-edit theme while it is pressed. The keys act while the focus is in the editor, so a query tab behind it keeps its own undo.
- Each color's picker offers a screen eyedropper where the platform provides one, and a row of the last eight colors set on any field, so one color can go on several tokens without typing its hex again. The row lasts until the app closes. Escape in the picker puts back the color the field had when the picker opened, and Escape in the hex field the color it had at the focus.
- A filter above the color fields finds a field by its name or its color, in any form: `#abc` finds `#AABBCC` and `rgb(170, 187, 204)`. Modified only shows the fields whose color changed since the editing session started. While a filter is on, only the color sections with a match show, opened.
- Hovering a color's swatch flashes every element that uses it, so the effect of a change is visible before it is made. The flash is skipped when the system asks for reduced motion.
- Custom-theme changes can be previewed live, across the whole application including the code editor.
- In every built-in theme, body text on each surface and status and brand colors used as text read at 4.5:1 or more. A chosen option in a list or menu draws its label in the body text color, and the check mark says which one is chosen.
- When the system asks for reduced motion, spinners, pulses and the loader stand still, menus, popovers and the command palette appear in place, and charts draw without their entrance.
- The open theme editor saves with Ctrl/Cmd+S as well as its save button, and the button is inactive until something has changed. The key saves while the focus is in the editor or on nothing; with the focus in a query tab, it formats that query.
- Closing the theme editor or going back to the library with unsaved changes asks for confirmation, and declining leaves both the editor and the preview as they were. Backing out or closing after confirming restores the theme that was active when the editor opened; applying a theme from the library moves that restore point to the applied theme. Revert restores the draft to how the editing session started — the copy as it was opened, the generated or imported theme as it arrived.
- Custom themes can be deleted from their card's menu and from the editor, and every delete asks for confirmation first. Deleting the active theme switches to Monghoul Dark. Built-in themes cannot be renamed, edited in place, or deleted.
- Themes can be imported and exported as JSON. Export sits on each theme's menu and, for the unsaved draft, in the editor; the file is named after the theme, and both success (with the path) and failure are reported. An imported file arrives as a new unsaved custom theme whose name is de-duplicated against the existing ones, and a file without colors and a name is rejected with a reason. A file saved with a byte-order mark imports normally.
- A theme that cannot be applied, saved, duplicated, or deleted reports the failure.

### 13.2 Interface visibility

- Users can hide optional footer items, sidebar sections, result views, result-header actions, query-toolbar actions, and secondary context-menu actions. The MongoDB result header can be hidden whole or item by item.
- The toggles live in the app menu's Interface section, grouped by where the feature appears and labelled with what that group is.
- One toggle hides its part on every engine that has it: hiding Export hides it on MongoDB, the SQL engines and Redis. A row names the engines that have its part, with one SQL tag for PostgreSQL, ClickHouse and SQLite together; a row with no tag is on every engine.
- A Show list at the top of the Interface section shows one engine's rows and the rows of every engine. It keeps its choice while the app runs and starts on All engines after a restart.
- Everything is visible by default and only explicit hides are stored, so a feature added by an update appears rather than staying hidden.
- Footer: current operations, the hotkeys button, the theme selector, the zoom control, the logs button, the AI button.
- Sidebar: the Favorite Queries section, the Pinned section, the new-folder button, the refresh button on tree rows. A hidden refresh button still shows its spinner while a row is busy, and F5 and the menu still refresh.
- Result views: tree, table, explain, chart, raw/JSON, visual. They apply to MongoDB, SQL and Redis console results.
- Result header: the whole header (MongoDB only, because a SQL result's paging is in its header), the view switcher, the result count and timing, export, fullscreen, the load-more bar.
- Query toolbar: explain, the connection, database and schema selectors, the date helper, the aggregation builder toggle, save to favorites.
- Right-click menus, grouped by where the click happens:
  - Sidebar tree: import, export (also the Export button of the Redis key browser), generate data, analyze or view schema, size and statistics, create index, create table with add column and table like this, Copy DDL, Copy as, Maintenance, validation rules, pin or unpin, snippets, Cluster Monitor, Database Map.
  - Tabs: clone, split right or down, move to panel, detach, reveal in sidebar.
  - Results: copy key, path or column name, filter by value, unset field, edit field, clone or insert a document or row, show diff, set default view, confirm a reference or add a relationship.
  - Redis keys: Copy Name as Base64 and Delete Keys Matching Pattern in the key list.
- A menu section whose every item is hidden disappears with them, rather than leaving an empty group. A submenu whose every row is hidden disappears too, such as a table's New submenu.
- The connection tree and app-menu entry always remain available.
- At least one non-chart result view must remain enabled. The toggle for the last one is locked on and says why, and chart may never be the only view. A SQL or Redis result whose own views are all hidden still shows one of them: its table when it has one.
- Hiding the active result view selects another visible view, on every engine.
- Hiding an action does not remove an equivalent keyboard or command-palette path where one exists — hiding the zoom control leaves its shortcuts and its scroll gesture working.
- Visibility settings persist per installation.

### 13.3 Display preferences

- UI zoom supports 50% through 200%, reset, and Ctrl/Cmd+scroll. It moves in fixed steps — 5% apart around 100% and coarser towards the ends.
- The status bar shows the current zoom level and is the interface path to it: it opens a control with step buttons, one-click presets (50%, 75%, 100%, 125%, 150%, 200%), and a reset that names the currently bound reset shortcut, and it names the modifier-plus-scroll gesture. The level is always shown, so nothing beside it shifts as the number changes. A preset closes the control; the step buttons leave it open, and each stops at the end of the range.
- The zoom level persists per installation, is reapplied at startup, and is one level for the whole application rather than one per window. Changing it in one window changes it in the others, detached ones included. A stored level that is no longer one of the steps is moved to the nearest one rather than reset.
- Result dates can use ISO, local, relative, or Unix display. ISO is the default, the choice applies to every result view at once, and relative time is shown alongside the absolute value regardless.
- The other preferences, such as tips, updates, telemetry and schema analysis, are in §19.4.
- Display preferences persist per installation, and a stored preference that is damaged falls back to its default instead of blocking startup.

---

## 14. Operation logs

- Operation logs provide an audit trail and searchable query history.
- The Operation Logs window is opened from the status bar's Logs button, from the four log commands of the command palette, and from the AI Activity window's link to a particular entry, which selects that entry even when it is not on the first page. A connection with no entries yet says so, with Show all connections in place of Reset filters. A window that comes back from under another one keeps the user's own view and filters rather than the ones it was opened with.
- The list reads every stored entry. The user's retention setting decides what is kept.
- Logged records include operation, connection/database/collection context, query, duration, status, error, result metadata, an optional response, and whether the user or an AI client caused the work.
- An entry's type is one of Query, Export, Import, Copy, Generate, Create, Rename, Delete, Index, Users, Other, Document change, Test connection, Connect, Reconnect, Disconnect, Load objects, Refresh objects, or Read details. An entry recorded by an earlier version keeps the type it had.
- Connection work is logged for every database type: a connection test, each real open of a connection, a reconnect after a lost connection and a disconnect. A failed one names the step it failed at, such as "Failed while signing in", above the stored message, which holds no password, host or user. A reconnect that Monghoul started on its own is marked Automatic and says why and which attempt it was.
- The list shows each query with the connection attempts it made folded under it. Type Connections lists every connection entry on its own, and says when an entry was opened for a query, except under an "Attempts of" chip, which already says it. The count line names how many entries the list holds, in the list's own scope, such as "9 operations" or "2,000 connection attempts", and how many of them failed, as a red link that sets Status Error. An empty list says what would show there for the filters set.
- Connection entries (tests, connects, reconnects, disconnects) and object loads (Load objects, Refresh objects, Read details) are hidden by default, so the list opens on queries and changes. The count line offers "Show connections and object loads" with how many there are; shown, they have a chip whose ✕ hides them again, and Reset hides them too. A type pick of connection or catalog work, the Automatic source, an "Attempts of" chip, and the command palette's connection commands show them without the switch. A query's own attempts always show under it.
- A query that opened a connection shows "3 attempts, 1 failed" on its row, and its chevron, or Right and Left on the keyboard, opens and closes the attempts under it; Left on an attempt goes to its query. The first 50 attempts show, and a larger group ends in Show all, which lists the group with its own pages, counts and export behind a removable "Attempts of" chip that names the query. A query whose attempt is still running keeps no tick and no Delete. The list is a tree for screen readers.
- An entry's detail shows its steps on its own time scale, such as waiting for a free slot, opening the SSH tunnel or connecting. A step with no recorded end is marked "no end recorded" and a running one "running"; neither is given a time. A time axis under the steps gives the scale's start and end, so a bar reads as a time. A query's detail lists its connection attempts with their step and a View attempt button.
- A connection or catalog entry's detail offers Open connection settings, for a saved connection that still exists, Copy summary and Show attempts for this connection, and no query actions. A test of a connection that was never saved offers Copy summary only.
- An entry's detail shows its query laid out for reading, as Format lays it out in a tab: MongoDB code with one chained call on a line, and SQL with one clause on a line in the engine's own dialect. A Redis command, a request that is cut, and code that does not format show as they were stored. The block's copy button copies the text as it shows. Copy Query and Open in Tab take the stored text. The AI Activity window shows a call's query the same way, in the language of its connection: SQL for PostgreSQL, ClickHouse and SQLite, plain text for Redis.
- An entry's status is Running, Success, Error, Cancelled, Interrupted, or Unknown outcome. Each status has its own icon shape, and the status filter offers all six.
- A document edited, inserted or deleted from the result view is recorded as the user's work, as a Document change. One that is stopped is recorded as cancelled.
- A stage preview or an Explain whose code can write, such as a pipeline with a merge or output stage, is recorded as a Query with its code, as the same code run in the tab is. A preview that only reads is not recorded.
- Tracked work includes queries, imports, exports, copies, data generations, renames, creates, deletes, and other mutations. A collection, index, validation, user or role write that the application stopped waiting for, after a disconnect, a delete or an edit of the connection, is recorded as cancelled.
- An entry is recorded when its work starts and shows in the list as Running until the work ends. Work that was still running when the application stopped is recorded as Interrupted at the next start, and nothing runs again by itself. A MongoDB query that had sent a write is recorded as Unknown outcome instead, as a SQL write whose commit was not confirmed is.
- An import, export or copy entry names the file or folder it used, but not the folder that holds it.
- Entries recorded by an earlier version get the same treatment the first time the new version starts: credentials are removed from their query and error, and their file paths become file names.
- A record keeps the connection's name as it was when the work ran, so entries from a deleted connection still name it.
- The list is a resizable split: entries on the left, the selected entry's detail on the right. The divider is moved by dragging or from the keyboard — arrows, Shift for a larger step, Home and End for the ends — between a quarter and about two-thirds of the width.
- The first page refreshes as soon as an entry begins, changes or ends, at most once a second, with a 30-second refresh as a safety net, so work logged while the window is open appears without reopening it. Scrolled down the first page, the list holds still and a New activity button takes it back to the newest entries. A later page keeps the entries it showed, new work does not move them, and new work there shows New activity too. New activity shows only for work the filters match. Reported storage size refreshes on a slower beat.
- Search covers query text, the command of a change to a collection, an index or a user, connection, database, collection, and errors, and matches on any part of a value.
- Search runs a short moment after typing stops, returns the list to the first page, and highlights the matched text in the rows.
- Filters cover operation type, status, connection, collection, and time range. The time range is a control beside the search. The others are under "+ Filter", Status and Connection first, and a filter that is set shows as a chip, such as "Status: Error": a click on the chip changes it and its ✕ clears it. The collection filter is chosen from a list of names and matches exactly, and the connection views hide it. The type filter offers the view's own types, with one entry for all the work of a category such as All connection work. The type, status and source options show how many entries each would list, a zero included. The connection filter lists the connections of every database type, and a connection that was deleted stays listed with its logged name.
- Time ranges are All Time, Last Hour, Last 24 Hours, Last 7 Days, and Last 30 Days. A relative range keeps sliding while the window stays open.
- The collection list offers every collection the logs mention rather than only those on the page, narrows with the other filters, and keeps the chosen name listed even when the narrowed scope no longer produces it.
- Changing any filter returns to the first page. Reset all appears while two or more filters are set.
- A source filter narrows the list to everything, to the user's own work, to work an AI client caused, or to Automatic work that Monghoul started on its own. A record with no recorded source counts as the user's. The filter is offered only where AI integration is available, where AI-caused or Automatic records already exist, or while it holds a value.
- A record an AI client caused is marked in the list with an assistant icon. Its detail names the source in words and links to the call that caused it in the AI Activity window; when that call has left the trail, the link says so instead of opening an empty window.
- Each row is two lines. The first shows its status as an icon with a shape per status, the type, the connection and namespace, and on the right the status in words for anything but a success, the duration and the clock time. The second shows the error on a failed entry, else the start of its query. The first entry of each day has the day above it, such as Today, Yesterday or Sun, Aug 30, and the full date and time show on hover. The row has no connection colour, so red in the list means a failure; the detail shows the colour as a small square beside the connection's name. A row is as tall as its content.
- Users can navigate logs by keyboard, select one or many entries, delete them, or export the filtered result.
- Below about 640 pixels the window shows the list alone, and a click or Enter on an entry opens its detail in the list's place with a Back button. Back and Escape return to the list with its filters, page, scroll position and selection as they were. In compare mode the comparison takes the list's place once both entries are picked; Back keeps the first entry and returns to the list to pick another second one.
- The first entry of a page is selected automatically when the page arrives, and stays selected when the refresh brings newer entries. The list is one keyboard stop. Down arrow in the search box moves into the list, and up arrow on the first entry moves back to the search box. Up and down arrows move the selection, and the list scrolls to keep it in view. Page Down and Page Up turn the page and select its first entry; turning the page with the pager does the same. Escape deselects without closing the window.
- Select mode adds a tick to each row. It offers Select page, which names how many entries the page holds, and Clear selection, and it deletes the ticked entries after a confirmation naming how many; its delete button names the count too. Done leaves the mode, and so does a delete. Space or Enter ticks the selected row, and a screen reader hears the ticked rows as the selected ones. An entry that is still running cannot be ticked. At most 500 entries can be deleted in one action.
- Two query logs can be compared side by side. Compare mode labels the first pick A and the second B, and names each side by type, duration and time, because two runs of one query share a namespace; a third pick starts a new pair. Only a query entry whose query was stored can be picked. Exit comparison leaves the mode. Compare mode and select mode are mutually exclusive, and both are named buttons in the toolbar.
- A single entry is deleted from the ⋯ menu of its detail pane, after a confirmation; it cannot be restored. An entry that is still running has no Delete. Clear all logs, in the toolbar's More menu, removes every entry that has ended after a confirmation, and is unavailable when there are none; work that still runs stays.
- A list that cannot be read says so, with the error and a Try again button, rather than showing the empty state.
- A log can be reopened as a query tab. The tab is titled after the collection, or after the entry's relative time when it has none, and the window closes once the tab opens. The action is offered for query entries whose query was stored, and the new tab never runs the query by itself. A change to a collection, an index, a user or a document, and an import, export or copy, has no such action. An entry whose connection was deleted opens a tab with no connection, and its bar asks for a connection.
- A change to a collection, an index or a user shows the command it ran, which can be copied.
- The query, command, response and metadata sections can be copied and independently collapsed. A collapsed section shows the first part of its content as a preview.
- The detail opens with a sentence that names the outcome, such as "Import failed after 8.41s" or "Query succeeded in 90ms · 1 attempt still running", then the connection, namespace, date and time; a rename shows the old and new name. It offers Copy Query and Copy Response as buttons. An error is shown first, above the query.
- Operation-log responses can be stored as:
  - None.
  - Stripped, with representative content; this is the default.
  - Full, by explicit user selection.
- Stripping shortens arrays to three items, nesting to three levels, and strings to 500 characters.
- Any stored response is truncated above a configurable size cap, which ranges from 5 KB to 1 MB, defaulting to 10 KB. A response that exceeded the cap is replaced with a truncation marker and the detail says so. The size control is hidden while the mode is None.
- With the mode set to None, a query's detail says the response was not stored and where to change that.
- Full response storage can persist sensitive application data. Selecting it constitutes consent to store the unredacted response locally and must be accompanied by a warning.
- Passwords entered through Monghoul's connection and user-management forms are never logged. Arbitrary query text and response fields are not automatically classified or redacted; users handling sensitive data should select None and clear existing logs as needed.
- Retention can be set to 100, 250, 500, 1,000, 2,000, 5,000, or unlimited entries. The default is 500.
- Changing retention applies immediately.
- Retention trimming keeps the newest entries, including when a burst of work is logged within the same second, and raising the limit again does not bring back entries already removed.
- A retention value the application refuses — a fraction, or zero — is reported rather than left looking as though it was saved; unlimited is expressed as -1.
- The operation log and the AI activity trail are cleared separately: clearing either leaves the other untouched, and no MCP tool can clear the AI activity trail.
- Approximate log storage is shown in the log settings, with a warning above 50 MB that opens them.
- The log view paginates at 50 entries per page, with previous and next controls and the range of entries shown against the total, such as 51–100 of 237. The header states how many entries match.
- Log settings, Export, Download server logs, Report an issue and Clear all logs are in the toolbar's More menu, apart from the list's own actions.
- Export as JSON and Export as CSV write every entry the filters match, not only the page on screen, with each entry's steps, to a file named for today's date. Connection attempts are included as entries of their own, and the CSV names each entry's operation and the query it belongs to. Captured queries go in only when Include captured requests is ticked; the tick is off each time the window opens. The toast says how many entries were written.
- Server logs can be exported for support: the last 1 MB of the application's own log file, to a file named for today's date. An empty log file is reported rather than written.
- Diagnostics and issue reports can include an optional description, error details, app version, the platform, the log file location, recent server logs, recent operation logs, and, for a component failure, its component stack.
- Report Issue and the AI Activity window open on top of the Operation Logs window. Closing them returns to Operation Logs where it was: the same filters, page, selection, folded sections, divider position and scroll position.

---

## 15. Current operations

- Every operation the application runs against a server is tracked and listed in one place: imports, exports, copies, database duplication, data generation, and user-requested schema analysis — which continue in the background whether or not their modal is open — plus the collection, index and validation writes of the sidebar, the user and role writes of user management, query, preview and explain runs, connection attempts and connection tests, database and collection statistics, sidebar refreshes, Database Map scans, and app-generated writes such as inline document edits.
- An operation is listed only once it has been running for about half a second, so operations that finish in a blink never flash on screen.
- The status bar carries an operations item only while at least one operation is listed; with nothing to show there is no indicator and no panel.
- Each row identifies the kind of operation and the connection it runs against, and shows a descriptive status with either a progress percentage, where the work can be measured, or an indeterminate indicator where it cannot.
  - Rows are ordered oldest first.
  - The connection is named. If the name cannot be resolved — the connection was deleted while its work ran — the row falls back to the connection's identifier. Operations that belong to no saved connection, such as testing a connection from its form, name none.
  - An operation that reports no percentage can start reporting one partway through, at which point its row switches from an indeterminate indicator to a filling bar.
  - A PostgreSQL or ClickHouse query that waits for a free slot on its connection says "Waiting for a slot" until it starts.
- A row whose operation belongs to an open tab of this window, such as a Database Map scan, a query or an export, opens that tab when clicked, and its title underlines on hover. Its Cancel stays separate. A row whose tab is in a detached window does not open it.
- The list reflects operations as they start, progress, and finish, including operations started from another window or by the AI assistant.
- An assistant's schema analysis, size and statistics reads, and replica-set status read are listed with the same titles as the app's own: "Schema analysis: database.collection", "Calculating size: database", "Calculating stats: database.collection" and "Replica set status". The footer's Cancel stops them. So does stopping AI access, and so does a disconnect, a delete, or an edit of the connection's address, login, SSH, TLS or timeout.
- The list is re-checked against the server periodically, so it recovers on its own if live updates are interrupted.
- Cluster Monitor's own periodic refreshes are deliberately not listed, so an open monitor tab does not fill the panel.
- Operations that support cancellation offer it from their row; those that do not offer no cancel action. The collection, index, validation, user and role writes and the database create and drop have no Cancel, because closing the connection does not stop a command the server already runs. A disconnect, a delete, or an edit of the connection's address, login, SSH, TLS or timeout stops the application waiting for them: the row ends as Cancelled, and the server can still finish the write.
- Cancelling stops the work, not just its progress display.
  - A cancelled or failed collection export or query export removes its incomplete output file, and leaves a file it was set to overwrite as it was.
  - A cancelled import, copy, duplication or generation keeps the documents already written.
  - A cancelled database export, duplication or import ends the collection in progress at once and keeps the collections already finished. The status of an export or a duplication says how many of the total it reached.
- Cancelling a connection attempt abandons it for real, releasing the SSH tunnel and client it was opening, and fails every request that was waiting on that connection.
- Only a running operation can be cancelled. A finished operation stays listed briefly with its outcome — Done, Failed, or Cancelled — and offers no cancellation. A cancelled operation is never re-reported as failed.
  - A cancelled row says why it stopped: "Cancelled by user" after a Cancel, a Stop or a tab close, and "Replaced by a newer run" when Run on the same tab started a newer query.
  - A completed or cancelled row stays for about five seconds; a failed one stays about ten, so its message can be read.
  - A failed row shows its error text in the error colour, and its bar stays where the work stopped rather than emptying. A cancelled row's bar likewise; a completed row's bar is full.
  - A run whose write may be saved, because its commit was not confirmed or it stopped after it sent a write, ends as Unknown outcome, not Failed, with the same shape as in Operation Logs, and a warning says to check the database before you run it again.
- If the cancel request itself fails, an error notice reports it and the operation keeps running.
- Background tasks announce their own end: cancelling one raises a "cancelled" notice naming it, and a failure raises an error notice with the reason. Operations run on behalf of something the user is already waiting on — queries, previews, explains, generated writes, connection attempts, sidebar refreshes and statistics — raise no notice, because the error is reported where the action was started.
- Closing a tab cancels the work that tab started — its query, preview, explain, generated write or schema analysis — and reports it as cancelled exactly as the row's Cancel does. This covers closing several tabs at once and tabs closed because their connection was deleted. Other tabs' work is untouched.
- Closing a progress modal does not cancel its task: the work continues and stays in the list.
- Quitting the application stops everything still running, without notices.
- A cancelled import, export, copy or duplication is recorded in the operation log as cancelled, with how much of the work completed, rather than as a success or a failure. A cancelled or failed generation is recorded with the number of documents it wrote, and its outcome is unknown when a batch had no answer when it stopped.
- The footer indicator shows the number of listed operations and, while any are running, aggregate progress — the average of the running operations that report a percentage, and a sweeping bar when none of them do. Once the last one finishes the indicator stops animating and turns neutral, its tooltip changes from the running count to "Recent operations", and the panel's header reports how many finished.
  - While anything is running, the panel's header reports the running count, and adds the number of finished rows still showing beside it.
- Users can expand the footer item to inspect individual operations, and close the panel with its close button, the Escape key, or a click outside it. Escape returns focus to the footer item, and does not reach the panel while a modal is open over it.
- The panel closes itself when its last row disappears, and never opens itself.
- Hiding the "Current operations" footer item removes the indicator and its panel. Operations are still tracked and cancellable from their own progress dialogs.
- The panel belongs to the main window's status bar. A detached tab window has none, but the work it starts is listed in the main window.
- The AI assistant can list the operations in flight, read one's progress, and cancel one — limited to the connections and databases its access scope allows.

---

## 16. AI assistant integration

- Monghoul can expose its supported workflows to an AI assistant through a built-in Model Context Protocol server.
- Everyday surfaces name this AI, not MCP: the status-bar control is AI, its panel is AI Activity, and its settings are AI Access. The protocol is named where it is needed — as the settings window's subtitle, in its connection snippets, and in the status-bar tooltip once an assistant is attached — because it is the term the client's own documentation uses.
- With the server off, the settings window is a setup flow rather than a switch: choose what the assistant may reach, decide what it may never touch, then start access. The address and token to paste into the assistant appear once access is running. The controls that bound an assistant come before the control that starts one, and nothing is saved until access is started — closing the window part-way changes nothing. Start saves every choice and turns the server on in one step. If that fails, the window stays in the setup with the choices in place, says why, and the server does not start. Once the server runs, each change in the settings applies at once, and the window says so. The settings window has an Open AI Activity action. The activity window opens on top of it, and closing the activity window returns to the settings with the port being typed and the open sections as they were.
- The setup flow opens on a limited scope with nothing selected when the stored scope is the fresh install's every-connection default, unless the server ran earlier in this session. A limited scope already stored shows as stored. Ticking a connection or a database there saves exactly what is ticked. A user who wants every connection reachable says so explicitly, and that choice is written together with starting the server rather than before it. Starting with nothing selected is allowed and is stated on screen.
- Once the server is running, how many assistants are attached is shown on the first row of the settings, and the connection snippet carries the same live status. It follows the protocol handshake, so it needs no test call.
- An assistant completing its handshake is announced with a toast naming the client, carrying the same AI marker every assistant-originated message does. It is the app saying that something is now attached, rather than a state a user has to open the AI panel to notice. Only a successful handshake announces itself: a refused or unauthenticated attempt is answered to the client and not to the user, and a session the app picks back up automatically is not a new arrival.
- Turning AI access off and on again does not put the user back through first-run setup: an access scope they chose deliberately survives the round trip.
- Users can enable or disable a running server, choose its port, and generate or replace an authentication token. The port is committed when the field is left rather than on every keystroke, and a value outside the valid range is refused with a message rather than silently ignored. The valid range is 1024 to 65535; an empty field means "choose one for me".
- A port the user chose is kept even when it is unavailable at startup: the server falls back to an OS-assigned one for that run and says so, rather than replacing the stored choice. With the server running, the port, server URL, connection snippets and token are summarised in one line — the port and whether a token is set — and expand on request: they are what a user needs when connecting a client and not afterwards.
- When no port can be opened at all, AI access stays switched on, because that is the user's choice, but nothing says it runs. The settings show "AI access could not start." with the reason and a Retry, which starts the server again with the stored settings. The Connecting row says "Not running" in place of a port, "Starting…" shows only while the server is starting, the AI pill in the status bar shows a red dot and opens the settings, and the AI panel says the server is not running.
- The token is created the first time the settings are opened and is never blank. Replacing it takes effect immediately and every client still using the old one is refused until its configuration is updated. If a launch cannot read the saved token, every assistant is refused, and the settings say so and how to recover.
- Ready-to-copy connection snippets are provided for the common AI clients. Each snippet sends the token in an `Authorization` header, Codex's through `http_headers` in its `config.toml`; the server URL Monghoul displays carries no token. An older setup with the token in the URL still works.
- The MCP service accepts browser-originated requests only from the application itself and from loopback addresses; the token is compared in constant time. A request carrying no browser origin at all — which is every command-line client — is accepted. A browser origin from anywhere else is refused outright rather than merely denied its response, so the request never runs.
- A request with a missing or wrong token is refused as unauthenticated, and one arriving while AI access is switched off is refused as disabled.
- Up to fifty assistant sessions can be connected at once; a further connection is refused rather than queued. A session that has been idle for four hours is dropped. A client whose session the app no longer recognises is picked back up automatically rather than failing.
- Each MCP tool is classified on two questions: whether its effect can be undone, and whether it reaches a database server or only Monghoul itself. Crossing them gives the permissions a user is asked to set:
  - **Looking at things** — always allowed, never asks. What an assistant can see is bounded by the access scope instead. It has no control of its own, only a statement that reads are always allowed.
  - **Changing the workspace** — tabs, panels, windows, the sidebar's organisation, themes, charts. All of it can be put back. Allowed on a new installation.
  - **Deleting things in Monghoul** — a saved query, a custom theme, a sidebar folder, the operation log. Gone for good, but no database is touched. Asks on a new installation.
  - **Reaching your databases** — running a query, copying a collection or a database, saving, testing or deleting a connection, cancelling work in progress. Asks on a new installation. Setting it to Allow shows a warning: queries, copies and connection changes then run without asking, and because a MongoDB query is JavaScript that runs inside Monghoul, the assistant can run code on this computer without asking.
- Each row is set to Ask first or Allow, and names how many tools it currently governs. That count follows what the assistant can actually reach: a tool or group switched off is not counted.
- The last two are separate permissions precisely because both are permanent: one switch covering a colour scheme and a dropped collection cannot be set correctly, and a user silencing the first must not have to un-gate the second. An installation that already recorded a review-mode choice keeps its meaning across both.
- Saving or testing a connection is governed by the database permission rather than the workspace one, although neither destroys anything: both dial, and store credentials for, an address the assistant supplied.
- Reversibility is named wherever a user meets it — on an approval, in the audit trail and its filter, and on a tool group — rather than named for what the protocol calls it. Closing a tab is reversible because reopening it restores its code; cancelling a running import is not, because the app cannot resume it.
- An operation set to Ask waits about a minute for the user, so a prompt decision returns the real result on the AI client's original call. After that it becomes a pending approval the client polls with `operation_get` and the request's operation ID; unanswered, it is automatically rejected after ten minutes and nothing runs. Only the ten-minute deadline is shown: the one-minute wait changes how the answer is delivered, not what is decided or what happens when it lands. A rejection is reported to the AI client as a decision rather than a failure, with an instruction not to retry.
- A decided operation's result stays readable to the client for ten minutes after the decision, so a client that comes back late still gets an answer rather than an error. A result nobody collected in that time is discarded; a request still waiting or still running is never discarded.
- An operation the access scope refuses never becomes an approval request, so no decision can widen the allowlist and no refused target is named on screen.
- Switching a tool or its group off, or narrowing the access scope, cancels every request still waiting that the new setting no longer allows. Approving one afterwards runs nothing, and the AI client is told Monghoul cancelled it rather than that the user rejected it. Approving a query checks AI access, the tool's switch and the access scope again, so a query request that arrived just after the switch went off is refused at the approval and runs nothing. Setting a permission row or a tool to Ask leaves a waiting request as it is, for the user to decide.
- An approved operation is re-checked against the tool switches and the access scope at the moment it runs, so switching the tool off or narrowing access after approving still stops it. Write protection is re-checked then too: if the target became protected, or protected differently, while the request waited, nothing runs, and the AI client is told to ask again so the user sees the protection. A protection removed meanwhile does not stop it.
- A connection's write protection is checked before the approval is raised, not after it is granted, and it raises the bar rather than refusing. A query containing destructive operations against a protected target, and a copy INTO a protected target, always ask — whatever the permission is set to, and never covered by "allow for this session". The request names the connection and the exact database or collection the protection covers, and its confirming action stays unavailable until the user separately ticks an override. Approving then carries that override through to the run, which is the only way an assistant's write crosses the setting. Reading a protected connection, and copying out of one, are unaffected and are never asked about on protection grounds.
- Write protection is checked after the access scope, so an assistant that cannot reach a connection never learns that a database on it is protected.
- An approval outlives the AI client's wait: approving after the client stopped waiting still runs the operation, and the client can read the result when it next asks. Approvals do not survive restarting the application, and a client asking about a request that is gone is told so definitively.
- Switching AI access off cancels every request still waiting, before the setting is saved, so no decision can outlive the server it belonged to. A restart of AI access, after a port change or when the app quits, cancels the requests made through it the same way, including one raised just as it stops. Work the user already approved runs on, and an assistant's own running work that the stop cancels is listed as "Cancelled because AI access stopped". That work includes a schema analysis, a size or statistics read and a replica-set status read, which the footer lists and its Cancel stops.
- Deleting a connection declines every request still waiting that targets it, including a copy into it and a request with no tab, in every window.
- An AI client that asks for the same operation again while the first request is still unanswered does not raise a second request: the repeat attaches to the one already waiting, and both are answered by the one decision, which runs the operation once. A request for a query reuses the review tab already open rather than opening a second holding identical code. Once a request has been answered, an identical one asks again.
- No more than twenty-five operations can wait for a decision at once; a further request is refused rather than queued, and the AI client is told to stop retrying and ask the user to clear the queue. A repeat of something already waiting attaches to it before that ceiling is tested, so retries can never fill the queue. Everything waiting can be declined in one action, from the activity panel, after a confirmation; each AI client is told the user declined, not that the request timed out.
- A non-destructive operation can be approved with "allow for this session", which stops that tool asking again until the AI client disconnects. It is held in memory, keyed to the AI client's session, and is never written to disk — restarting the application or reconnecting starts asking again. Destructive operations are never offered it. Only an approval that takes effect grants it: approving a request that has already expired, been declined in another window or been cancelled grants nothing. The grant also ends when the session goes idle for four hours and when AI access is switched off, and it can never cover a write-protected target, a blocked tool, or something outside the access scope. There is no matching "decline and stop asking". Setting that tool, or its permission row, to Ask ends the grant at once. A change to another row keeps it.
- While a dialog covers the activity panel, a compact indicator above it reports how many requests are waiting and opens the panel. Requests keep their countdown behind a dialog, so this is the only approval surface allowed over one.
- A request opens the AI Activity panel, which docks beside the workspace rather than covering it, and appears there as a card naming the operation, where it lands, any destructive methods found in submitted code, and the time left before it is declined automatically. Its actions are stacked full width. The queue states once, above the cards, that nothing runs if requests are ignored. A request for a query carries an action that brings its tab to the front, so the code can be read beside the decision, and each destructive method it names is itself a link: pressing one brings the tab forward and scrolls the query to that method, selected. The same names on the tab's own banner do the same without moving the tab. If the method is not in the editor on screen — the query was edited, or the tab is showing the visual builder — it says so rather than doing nothing. The panel never takes focus; a keyboard shortcut opens it on the first waiting request, and a new request is announced without interrupting.
- Every tool that can ask for permission has its own wording. The card's heading names the action and what it lands on — "Delete saved connection 'Production'" — and the line under it says what happens and, where that is the reassuring half, what does not. The confirming button carries the same verb as the heading rather than a generic Approve; the declining one withholds permission rather than rejecting the assistant. The tool's own identifier stays available on the card and in the audit trail. A tool with no wording of its own falls back to its name and a generic sentence.
- The wording is built from the same redacted arguments the audit trail keeps, so a card can never name a value that was withheld from the trail, and the two can never describe one call differently. It carries no risk claim of its own: the risk shown is the tool's classification.
- The name of a thing a call destroys is resolved before the call runs and kept with the entry, so a row describing a deleted tab, theme, saved query or sidebar entry still names it afterwards.
- Once the AI client stops waiting on its original call, the card keeps counting down to the deadline that automatically rejects it, and says that the assistant is checking back. The decision itself is unchanged.
- Approving an assistant's query runs it in the same step, under the request it answers: the app checks that the query and the connection's settings are still the ones reviewed, then runs it once. Approving twice runs nothing more. If the query changed after it was reviewed, the approval is refused with "The query changed after you reviewed it. Check it and approve it again."; if its tab was switched to another connection or database, with "The tab's connection or database changed after the assistant asked. Switch it back, or reject this request."; if the connection's settings changed after the assistant asked, it is refused with "The connection's settings changed after the assistant asked. Reject this request and ask the assistant again." The assistant's later reads of the request and of its tab answer with that run's own result, even after the tab is run again.
- While a query waits for review its tab cannot be run directly ("This query is waiting for your review. Approve or reject it on its card first."), its results cannot be exported with the all-matching scope either, and an assistant cannot change the tab's code until the user decides.
- A query whose tab is open in a detached window can only be approved from that window. Elsewhere the approve action is unavailable and says where to answer, because the code on screen in another window is not what would run. Rejecting stays available everywhere.
- An activity panel — AI Activity — lists everything waiting for a decision, a live feed of recent AI activity, the number of connected assistants, and routes into the AI Access settings and the full history. **View all activity** opens that history as a window of its own: the whole stored trail, filterable and paged, with a detail pane. It is not part of the Logs window. A feed entry leads with its time, carries an icon distinct per outcome, and describes what the call did in the same words the request used rather than naming the tool. Anything other than a plain success states its outcome in words as well. Risk is not restated on a finished call.
- Any entry in the live feed opens in the AI Activity window, landed on that entry: the feed is a summary, and the arguments, the untruncated error and the links to the operation log and the tab are in the detail pane. **View all activity** still opens the window on the newest page.
- A call you have approved says **running** while it runs, and only then its outcome. Approving takes the request out of the waiting queue, and an operation like copying a database can take a minute after that. A request nobody has answered yet says waiting.
- An entry's detail pane links out to the operation log it produced and to the tab it opened. The tab link reaches a tab wherever it is: one in a panel is brought to the front, and one detached into its own window raises that window. Once that tab has been closed the link is replaced rather than left dead: where the trail kept the query, the entry offers to reopen it as a new tab.
- The query an entry submitted is shown as its own syntax-highlighted, collapsible, copyable block above the argument table, rather than as one row of it. It can be opened as a new query tab against the connection and database it named — never run automatically, whatever the connection's run-on-open setting says, because the query was written by an assistant. A query the trail only kept the start of can still be read and copied but is not offered as a tab, since what would open is not what ran.
- An AI-initiated query that runs without review has no `fetch`: the query sandbox withdraws it, and calling it fails with a message saying so and pointing at putting the query in a tab for the user to run. A query the user runs from the app keeps it, including one an AI client wrote and the user approved. This is not a boundary: the query environment is not one (§3.3), so a query that runs without review can reach the network and this computer by another route. The approval is the boundary, and a fresh install asks before every query.
- An assistant can read which connections are write-protected and what the protection covers — the whole connection, or named databases and collections — as part of listing connections. It is read-only: an assistant can never change the setting, since a guard it could disarm is not a guard. Knowing beforehand is what lets it say a query will need approving rather than springing an approval on the user. A protected database the access scope hides is not named, and a list emptied that way is never reported as covering everything.
- An assistant's queries can be set to run without opening a tab, so exploratory work does not fill the workspace. It removes the tab and no gate: a query the permissions send to Ask first still opens its review tab, and so does a destructive query aimed at a write-protected connection — an approval is read in a tab, and there is no approving one without it. The run is otherwise identical, including the withdrawn network access, and it is still recorded in the operation log and the AI activity trail, which is where it is read back. The setting is off by default, and while every query is being asked about the settings say so rather than leaving a switch that appears to do nothing.
- Access can be unrestricted or limited to selected connections and databases.
- Limiting access bounds which connections and databases the tools may target. A query that gets through still runs with the connection's own MongoDB privileges, and the setting says so: for a hard boundary the connection should point at a MongoDB user restricted to what should be reachable. Connection-level selection is absolute; database-level selection is a targeting rule.
- With restricted access:
  - Discovery results exclude inaccessible connections, databases, tabs, favorites, pins, logs, windows, sidebar entries, and in-flight operations. A saved query the scope hides cannot be removed by its ID either. A query favorite with no connection is not listed. A panel stays listed with its out-of-scope tabs removed. Operations that belong to no connection remain listed.
  - Any action targeting an inaccessible connection, database, tab, or operation is refused. The refusal names the setting to change, so the assistant can say where the limit came from instead of retrying.
  - Paginated results are filled from the accessible rows, so a page is short only when there are no further matches.
  - An empty allowlist grants no access.
  - Connection-wide access includes databases discovered later; database-specific access does not.
  - A call that targets a connection itself rather than a database — refreshing its database list, reading replica-set status — is allowed even when only some of its databases are.
  - Database names that no longer exist on a connection are removed from the allowlist, and a connection left with none is removed from it. Connections that have not been synced are left untouched.
  - Ticking a connection selects all of its databases, including ones added later. Unticking its last database removes the connection from the list, because listed and reachable are the same question.
  - The assistant is told the limit exists, so it can explain a refusal rather than guessing.
- A stored access scope the application cannot read — damaged, or written by something else — grants nothing until the user chooses again. It is never read as unrestricted. A damaged entry for one connection takes that connection out of scope, and is never read as every database on it.
- Saved tool switches or permissions that the application cannot read act at their strictest until the user saves them again. Damaged tool switches turn every tool off, damaged group switches turn every group off, and damaged permissions put every row on Ask. AI Access shows a notice that names what is damaged, and an assistant that calls a tool is told the switches cannot be read. Changing another setting leaves the damaged one as it is.
- Access scope changes take effect on the next tool call, with no restart and no reconnection.
- MCP access limits do not replace MongoDB permissions.
- AI-initiated query and chart changes appear in the open application without manual refresh.
- The AI access server speaks version 2 of Monghoul's MCP API, with 98 tools. Every ability of the 1.x tools is kept, under new names: a tool is named for what it acts on, then the action (`query_execute`, `profile_list`), and MongoDB-only tools start with `mongodb_`. A 1.x tool name runs nothing: the answer names the 2.0 tools that carry it and the migration guide, and AI Activity shows the same text. `server_info` lists the tools an assistant may use and maps each 1.x name to the tools that replace it, so saved instructions can be updated.
- AI Access links to the 2.0 tool guide on monghoul.com, below the client snippets and in the rename notice. The guide maps each 1.x tool and its arguments to 2.0, for a client that was set up for 1.x.
- Every tool checks its arguments strictly: an argument a tool does not know is refused rather than ignored, so a misspelled option fails visibly.
- `server_info` also gives the API version, the database types with what each supports, and the runtime generation that an assistant's operation IDs carry. It names no tool the user has switched off.
- An assistant names each query it runs with an operation ID of its own choosing, built from that generation. Sending the same call again with the same ID never runs the query twice: it answers with that operation. The same ID with a different query is refused as a conflict, and an ID from before the app restarted is refused as expired.
- `query_execute` takes the native MongoDB request: the database and the query code. It answers in one of four states: completed, with the result; accepted, still running; review-required, waiting for the user in a tab; or rejected, with an error code. It waits up to 30 seconds for the result by default, and an assistant can ask for a shorter or longer wait, up to 55 seconds; a query that runs longer is read later.
- `query_explain` reads the plan of a PostgreSQL, ClickHouse or SQLite statement as JSON, with the findings of §5.5. The mode estimate, the default, plans the statement and runs nothing. The mode analyze runs a read and asks for review as `query_execute` does, and a data change is never run. Its options are the Explain options of §5.5, and a ClickHouse option is the kind of the mode. The answer is versioned, lists the 50 steps with the largest share of the time and the steps above them, and gives the findings' statements for the user to read. MongoDB and Redis are refused, and the refusal names the way that exists.
- `result_get` reads an operation's own result by its ID, never whatever a later run left in the tab. The answer is bounded to 1 MiB: whole documents are left out to fit and the answer says how many, and printed output goes before any document. No value is cut or rounded. It also says whether the result is live, read from the stored tab, or no longer available because the connection keeps results off disk.
- `operation_get` reports where a request stands: waiting for the user, running, completed, rejected, or expired. With no ID it lists the requests that wait or were decided recently. Background work such as exports stays in `operation_list`.
- An assistant can read a run the user started: `tab_get` and `workspace_get` give each query tab's latest operation ID, which `result_get` accepts. Access scope applies to it as to any other target.
- `query_execute` can run with a tab or with none (`presentation.mode`). With no choice, the AI Access setting that turns query tabs off decides. A query that needs review always opens its tab.
- `pin_set` pins or unpins a collection and answers whether anything changed; a repeat changes nothing and sends no update to the app.
- `workspace_update` takes the tab's code revision, which `tab_get` and `workspace_get` show. An edit based on an older revision is refused with the tab's current code, so an assistant does not overwrite a newer edit the user made.
- `tab_close` does not close a tab whose query is running or waits for the user's review: it names the operation, and an assistant stops a run with `operation_cancel` first. Closing a tab yourself still stops its run.
- `profile_create` takes the same connection input the connection editor saves, and `profile_delete` keeps the deleted connection's saved queries or moves them to another connection the access scope allows.
- `resource_list` fetches the live database names, or a database's collection names, and stops there; index lists stay with the collection-structure tools. `resource_describe` describes a connection, database or collection from the cached tree, with what the connection's database type supports, and calls no server.
- A profile saved by a database type this version cannot use is never opened by a tool: every tool answers that it is unavailable. A profile that does not exist is answered with the same error code by every tool.
- The upgrade carries the AI Access switches over to the new names. A switched-off tool stays off. Where one new tool replaces several 1.x tools whose switches disagreed, it stays off and is marked for the user to decide, and a per-tool approval setting is kept only where it does not loosen what any replaced tool asked for.
- While a tool is marked, AI Access shows one notice: the tools have new names, the switches carried over, and which tools need a decision. Each marked tool is listed with the 1.x tools it now includes, and Turn on or Keep off decides it in one click, also for a tool of a group that has no switch; a tool kept off there can still be switched on from its row. Its row in its group says it needs a decision.
- AI Activity's tool filter lists the 2.0 tool names and finds the entries 1.x recorded under the names a tool replaced; the entries keep the names they were written with. An entry shows the operation it ran with the digests of what the assistant sent and what the user approved, and an approved query the user edited before it ran says so.
- The following essential tools are always available: server_info, profile_list, resource_list, resource_describe, query_execute, query_explain, operation_get, result_get, workspace_open, workspace_get, workspace_update, tab_activate, and toast_show.
- The discover_tools, enable_tools and disable_tools meta-tools are also always available.
- Additional capability groups can be discovered, enabled, and disabled by the AI client. Essential and meta-tools cannot be disabled; disable_tools affects only optional tools. A newly enabled tool becomes callable on the client's next turn.
- An AI client can ask for every group at once. What that can reach is bounded only by the groups and tools the user has switched off, and by the access scope.
- The seventeen capability groups, their plain-English names, and the tools each holds:
  - **Queries and results** (essential, cannot be switched off) — server_info, profile_list, resource_list, resource_describe, query_execute, query_explain, operation_get, result_get, workspace_open, workspace_get, workspace_update, tab_activate, toast_show.
  - **Tool loading** (meta, cannot be switched off) — discover_tools, enable_tools, disable_tools.
  - **Structure and maps** — mongodb_index_list, mongodb_schema_analyze, mongodb_database_stats, mongodb_collection_stats, mongodb_map_get, mongodb_map_scan, mongodb_map_open, mongodb_map_join_path, mongodb_map_findings, mongodb_map_set_verdict. PostgreSQL, ClickHouse and SQLite have the same six map tools under their own names: postgresql_map_get, postgresql_map_scan, postgresql_map_open, postgresql_map_join_path, postgresql_map_findings, postgresql_map_set_verdict; clickhouse_map_get, clickhouse_map_scan, clickhouse_map_open, clickhouse_map_join_path, clickhouse_map_findings, clickhouse_map_set_verdict; sqlite_map_get, sqlite_map_scan, sqlite_map_open, sqlite_map_join_path, sqlite_map_findings, sqlite_map_set_verdict. All read-only except the four tools that end in `_map_open`, which open or focus a tab, and the four that end in `_map_set_verdict`, which write to the Database Map only. mongodb_map_get answers from the last Database Map scan (§9.6) and never starts one; mongodb_map_scan starts the same budgeted scan the tab runs. mongodb_map_join_path returns the shortest chain of references between two collections and its `$lookup` pipeline as text, and runs nothing. mongodb_map_findings returns the Findings view's list in the same words. mongodb_map_set_verdict confirms, dismisses or clears a verdict, or adds a relationship: the map shows which assistant did it, by the name its client gives, and an added relationship counts as Likely until the user confirms it.
  - **Tabs** — tab_search, tab_get, tab_restore, tab_open_markdown, tab_set_split, tab_set_fullscreen, tab_close, tab_clone, tab_reorder. Closing a tab counts as reversible, because tab_restore brings it back.
  - **Split panels** — panel_split (with a tab, it moves the tab into the new panel), panel_move_tab, panel_remove, panel_resize.
  - **Separate windows** — window_list, window_detach, window_reattach, window_set_bounds.
  - **Charts** — chart_set.
  - **Saved connections** — profile_test, profile_create, profile_delete. All three are governed by the database permission.
  - **Pinned collections** — pin_list, pin_set (pins or unpins).
  - **Saved queries** — favorite_list, favorite_save, favorite_remove.
  - **Operation log** — activity_list, activity_capture_get, activity_capture_set, activity_clear. Nothing here reaches the AI activity trail.
  - **Background tasks** — operation_list (all of them, or one by its ID), operation_cancel.
  - **Copying data** — mongodb_collection_copy, mongodb_database_copy. Both reach a database and both are permanent. mongodb_database_copy copies indexes, skips the server's own `system.*` collections and recreates views as views.
  - **Appearance** — theme_list, theme_get, theme_schema_get, theme_activate, theme_create, theme_update, theme_delete.
  - **Sidebar** — sidebar_tree_get, sidebar_reveal (a connection, database or collection), sidebar_set_expanded (expands or collapses), sidebar_set_visible, sidebar_folder_create, sidebar_folder_rename, sidebar_node_move, sidebar_node_reorder, sidebar_folder_set_collapsed, sidebar_node_remove.
  - **Replica set status** — mongodb_replica_status.
  - **Redis keys** — redis_scan_keys, redis_read_key. Both read only: one scans the keys of a database a batch at a time, and one reads a key and a page of its value (§23).
- Nine tools are permanent in effect: query_execute, profile_delete, operation_cancel, mongodb_collection_copy and mongodb_database_copy reach a database; favorite_remove, activity_clear, theme_delete and sidebar_node_remove do not leave Monghoul.
- Users can block a capability group outright. A blocked group is not offered by discovery, is refused when the AI client asks to enable it — including a request for every group — and is refused again on every call, so blocking one takes effect on an assistant that is already connected.
- The settings are ordered by consequence: what an assistant can reach, then what it may do without asking, then which tools exist. Access scope is a titled section like its neighbours.
- A group that is switched off reports none of its tools as reachable and drops its risk label, rather than continuing to describe contents that are out of reach.
- The list of groups is summarised until asked for — how many there are, and how many are switched off — and each group is then one line: a plain-English name, how many tools it holds, what is in it, and a switch. A group that holds nothing permanent is described in a word that is true of every tool in it — read-only, or reversible; a group that does hold permanent tools states how many rather than describing the whole group as permanent, because most of its contents will not be. Opening a group reveals a sentence describing what an assistant could do with it, so the reason to switch it off is available without sixteen of them being on screen at once.
- An opened group also lists the tools it holds by name, most dangerous first, each with what it does, what it can cost, and its own switch. The names are identifiers and are shown as such; they are two levels of disclosure in, because the decision is made on the plain-English description and "which tools exactly" is the follow-up question rather than the first one.
- An individual tool can be switched off inside a group that stays available. It is then not offered to a new assistant, is refused if one asks to enable it, and is refused on every call — so switching it off takes effect on an assistant that is already connected. The assistant is told the rest of its group still works, so it does not abandon the ones it can use. The group's row then says how many of its tools remain reachable.
- Switching a whole group off already forbids everything in it, so the individual switches inside are inert while it is off rather than offering a decision that changes nothing.
- Each tool in an opened group also carries its own answer to *when do you want to be asked* — follow the permission row that governs it, always ask, or never ask. It is shown as the row's current answer until it is changed, so a tool with no exception still says what calling it does. This is the durable version of the per-session "stop asking" on an approval: it survives restarts, and it moves one tool rather than the whole row. Setting a tool back to follow its row removes the exception rather than freezing today's answer. A read-only tool has no such control — reads are never gated. A tool an assistant cannot call has none either, and switching a tool off does not discard an exception already set for it.
- The Permissions section names every tool that has its own answer, under the rows it overrides, with one action that puts them all back. An exception set two levels of disclosure away must not be invisible from the rule it overrides.
- The control is a switch rather than a block action: nothing in the section destroys anything, and switching a group off is the cautious choice. Two groups cannot be switched off — the one holding queries and results, which is the minimum an assistant needs, and the one it learns decisions through — and the reason is stated once above the list rather than on each of their rows.
- The tools that enable and disable capability groups are classified as writes rather than reads: they change what the AI client can reach.
- Capabilities include connections, queries, schema, statistics, import/export/copy, indexes, tabs, panels, windows, sidebar organization, favorites, pinned collections, themes, charts, notifications, operation logs, background tasks, and replica-set status.
- A query an AI client asked to run is created as a tab the user can read, edit and run. Closing that tab declines the request.
- That tab carries a banner naming what is waiting, with a Review action that opens the AI panel on that request. The decision itself is made in the panel — the tab is where the query is read and edited. A tab detached into its own window is the exception: no panel exists there, and the main window will not answer for it, so the banner carries the full decision instead. It states that approving runs what is on screen at that moment — and it does: through the same path as a query the user runs, with write protection and the query sandbox unchanged, and still attributed to the AI client. Once the query on screen differs from what the assistant submitted, the banner says so — an Edited mark and a past-tense sentence confirming that the user's version is the one an approval will run. A query longer than the 10 KB the audit trail keeps is compared only over the part that was kept, so it is never reported as edited on the strength of a difference nobody can see. Declining leaves the tab in place as an ordinary tab. When the request ends with nothing run, the banner says how: it timed out, you declined it, or Monghoul cancelled it because AI access or the connection changed. That note offers Copy to new query, which opens the query on screen, with your edits, in a new tab of your own on the same connection and database. The new tab runs only when you run it.
- While the request waits, the tab's Run and Explain are unavailable and say to use Approve & Run, and its Run and Explain shortcuts, the tab's menu, the command palette, the aggregation builder's stage preview and Profile candidates show the same hint and run nothing. The connection and database selectors stay where the assistant asked until the request is decided.
- The banner's standing label is that the query runs code with database access, which is what is true of every query. It turns red, and names them, only when a destructive operation is actually found in the submitted code. An approval card for the same query follows the same rule, so the two surfaces never describe one query differently — the tool's risk classification is unchanged, and this is the label rather than the policy. Below roughly 640 pixels the banner becomes two rows rather than crushing its controls.
- A tab's context menu offers to close every tab an AI client opened in the window in one action (§7.4).
- MCP activity is recorded to a persistent audit trail of the 1,000 most recent entries, kept across restarts. Each entry records the tool, the connection and database it targeted, which AI client asked, the outcome as the tool itself reported it, any approval decision and how long it took to make, and the duration of the call. Refused calls are recorded as refused. A request the protocol itself rejects before any tool runs — a malformed frame, an unknown method, a tool this session has disabled — is recorded too, as an error naming what was attempted, so an assistant that reports a failure always has a matching entry. An entry still waiting for a decision is never evicted to make room, so the trail can sit briefly above 1,000 while requests are outstanding.
- The outcome recorded is the tool's own verdict, not the transport's: success, error, refused by the access scope, rejected, expired, or still waiting.
- The retention figure is fixed. It is not a setting, because a limit the audited party can turn down to one entry is not a limit.
- The two calls an AI client makes only to poll — asking about an approval, and asking for a tab's result — are left out of the trail when they succeed, since one waiting decision produces dozens of them. A failed poll is still recorded.
- An assistant counts as connected while it holds the notification channel it opens on connecting. One that is quit, restarted, or reloaded stops counting immediately rather than lingering: clients rarely announce that they are leaving, so the count follows the channel instead of waiting for a goodbye. A client that reconnects is picked back up with the permissions it had already been granted.
- The AI client's name and version are taken from the connection handshake and stored on each entry, so an entry still says who asked after that client has disconnected. The name is what the client reports about itself and nothing verifies it — it is a label for attribution, never a permission: what an assistant may do is decided by the settings and the token it presented. Where several assistants have been active, the trail can be filtered by client; with only one, no such filter is offered. Entries recorded before a client identified itself, and sessions the app re-established after one dropped, carry no name rather than a guessed one, and read as an unnamed assistant.
- Tool arguments are recorded at one of three levels. The default keeps target identifiers as given and query code as written up to a size cap of 10 KB, and reduces every other value to its shape; the level's name says that it includes query text, and the setting states it. A metadata-only level keeps the targets and reduces the query code to its shape as well, for users who do not want submitted query text stored. Recording the full arguments is an explicit user selection; it constitutes consent to store them locally and must be accompanied by a warning. Arguments whose field names identify a credential — URIs, passwords, tokens and other secrets — are redacted at every level and at any depth. Redaction reads field names, so it cannot catch a secret typed into query text, and the setting does not claim otherwise.
- The audit trail is explored in the AI Activity window — its own window, not part of the Logs window — filtered by tool, outcome, risk, connection, time, and text. The tool and client filters list everything that appears anywhere in the trail, not only on the page being read. An entry links to the operation log it produced and to the tab it created.
- An entry's risk is stated in words in its detail, with the labels the approval card uses; the rows leave it out, because on a finished call it is history rather than a decision. A declined or expired entry names its outcome once, and an approved one says how long the approval took. A row names where the call pointed only when its description does not already say so, and a connection entry names the client that connected. Durations read as seconds above one second, as in the Operation Logs window.
- The window keeps the Operation Logs window's keyboard: the list is one keyboard stop, down arrow in the search box moves into it, the list scrolls to keep the selection in view, and Page Down and Page Up turn the page. A list that cannot be read says so, with a Try again button, and the pager states the range of entries shown against the total. The window shows its empty state only once the count says there are no entries; while the count loads, or after it failed, it shows the list and no count.
- Going from an entry to its operation log and closing that window comes back to AI Activity where it was: the same filters, page, selection and scroll position. The operation log's link back to the call closes it rather than opening a second AI Activity window, and the same holds the other way round.
- Only the user can clear the audit trail; no MCP tool can. Clearing the operation log leaves it untouched.
- Queries and copies an AI client initiated are attributed to it in the operation log, tabs it opened are marked as its own in the tab strip and in a detached window's titlebar, and a notification it sends carries the same assistant icon.

---

## 17. Extended JSON and BSON behavior

- Every query result — a tab run, an aggregation-builder preview, an explain, and a query an AI assistant runs — reaches the app the same way: as relaxed Extended JSON, with one repair applied on top, so that a 64-bit integer too large for a JavaScript number keeps its exact value instead of being rounded.
- Results display ObjectId, Date, Binary, Timestamp, UUID, MinKey, MaxKey, RegExp, Code, DBRef, and supported numeric BSON values with type-aware presentation. A type badge names the type beside the value.
- Which BSON types survive the trip is what decides everything below:
  - Arriving with their type intact: ObjectId, Date, Decimal128, Binary and its subtype, UUID, regular expressions, Timestamp, MinKey, MaxKey, JavaScript code, a Double that is NaN or infinite, and a 64-bit integer whose magnitude exceeds 9,007,199,254,740,991.
  - Arriving as ordinary JSON, indistinguishable from a plain value: Int32, Double, a 64-bit integer within ±9,007,199,254,740,991, and a symbol, which arrives as a string.
- A 64-bit integer inside that range therefore behaves as a number for the rest of its life in the app: it badges as a number, the inline editor opens it as a 32-bit integer or a double, and saving or cloning the document writes it back as one. Only a 64-bit integer beyond the range keeps its type through an edit, a clone, or an insert.
- A UUID is a Binary value with subtype 4 and is presented as one, except where a document is named for confirmation, where it is written in the usual dashed form.
- A code-with-scope value and a database reference each carry more than one field, so they are shown as ordinary documents rather than as BSON values, and a statement generated from one is not accepted by the server.
- A date outside the range a timestamp string can express — before 1970, or from the year 10000 on — is carried as an exact millisecond count rather than as text, and is still shown and regenerated as a date.
- Negative zero does not survive relaxed Extended JSON: a Double of −0 is written as 0. Canonical Extended JSON keeps the sign.
- A field's name never changes how its value is read. A document with a field named `_bsontype`, the key the `bson` library uses for its own type tag, is shown, copied, exported and sampled as the document it is. MongoDB stores such a field, but the Node.js driver will not write one, so a write that sends the whole document, such as Edit Document or Clone, fails with an error and writes nothing. An inline edit of one of its other fields works. A sub-document whose one field is `__date`, the name the app's parts use to send each other a date, is shown as that sub-document too.
- A sub-document whose one key starts with `$`, such as `{ "$oid": "…" }` or `{ "$date": "…" }`, is a document that MongoDB 5.0 and later store as it is. Extended JSON text cannot tell it from the BSON value its key names, and that limit is in the text form itself. So wherever the app shows or writes that text, the two look the same:
  - The Table, Tree and JSON views show it with the type its key names, such as ObjectId.
  - Copy Document and a JSON export write it as the same text as that BSON value. An import reads such text as the BSON value: `{ "$oid": "<24 hex digits>" }` is stored as an ObjectId, and `{ "$oid": "abc" }`, which is no valid ObjectId, makes the import skip that document.
  - The loaded-results export writes the value inside it, as it does for a BSON value.
  - Edit Document and Clone write it back as a sub-document, because the result notes each one. A result with more than 10,000 exact-type notes keeps none, and then Edit Document and Clone write the BSON value its key names in its place.
  - An inline edit of it is refused, so the inline editor never writes the BSON value in its place.
  - A sub-document with a `$` key and other keys, such as `{ "$oid": "…", "x": 1 }`, is an ordinary document everywhere.
- A query whose value is a collection or database handle rather than documents produces a short acknowledgement naming it, and a value that cannot be represented at all produces a bare acknowledgement, rather than failing the run.
- Copy, edit, insert, clone, and filter actions generate runnable MongoDB constructor syntax only when the decoded result retains the BSON type and exact value. For the types it does retain, the generated code uses the shell constructors — `ObjectId`, `new Date`, `Long`, `Decimal128`, `Int32`, `Double`, `BinData` with its numeric subtype, a regular-expression literal, `Timestamp`, `MinKey`, `MaxKey`, `Code` and `DBRef` — and those are the same constructors the query environment provides, so the generated statement can be edited and re-run as an ordinary query.
- The two copy actions are not code:
  - Copying a document copies Extended JSON, not constructor syntax. A value whose exact type relaxed Extended JSON would lose, such as a whole-number Double or a 64-bit integer, is written with its type.
  - Copying a value copies its exact text and not the text on the screen: a UUID as its text, other binary data as base64, and stored code as its source.
- Generated filters address a document by whatever type its `_id` is — ObjectId, string, number, Decimal128, Binary, UUID, 64-bit integer, or a compound key — and say so plainly when the document carries no `_id` at all. The generated edit, delete and unset actions are offered for a document whose `_id` has any value but null; a document with no `_id` keeps clone, insert, filter-by-value and the copy actions, and its write rows say why they are off.
- Values can be edited as String, Int32, Long, Double, Decimal128, Boolean, Null, Date, or ObjectId. Every other BSON value — a Timestamp, MinKey or MaxKey, a Binary or UUID, a regular expression, stored code, and any document or array — opens as text, so saving it replaces the BSON value with a string.
  - A plain number opens as a 32-bit integer when it is whole and as a double otherwise.
  - The limits are the BSON ones and are enforced before anything is written: ±2,147,483,647 for a 32-bit integer, the signed 64-bit range for a long, and Decimal128's own precision. A value the chosen type cannot hold is refused with a message naming the limit.
  - Text that is not a number of the chosen type is refused rather than silently truncated: `1.9` is not a 32-bit integer and `42abc` is not a number, though `NaN` is a valid double.
- Once relaxed decoding has discarded a BSON subtype or numeric precision, Monghoul cannot reconstruct it. Actions generated from that result use the decoded JSON value and must not claim exact preservation.
- Canonical Extended JSON is offered in exactly one place: the collection export dialog's advanced JSON options, as **EJSON Mode**, with `Relaxed (Human-readable dates)` as the default and `Canonical (Strict type fidelity)` beside it.
  - Database export and both result-export scopes have no such choice and always write relaxed.
  - The loaded-results JSON export is not Extended JSON at all. It strips every type wrapper, so a 64-bit integer or a decimal is written as a JSON string, a binary as base64 text, and a timestamp, regular expression, key or reference as a readable label. It is a readable export, not a re-importable one.
  - CSV and Excel exports carry no BSON typing either: values are written as text and dates as ISO strings.
- On import there is no canonical/relaxed choice. A `$numberLong` is read at full 64-bit precision whatever form the rest of the file is written in, and is stored as a 64-bit integer rather than widened to a floating-point number. Other numbers in the file are unaffected: a plain integer is stored as it always was. A document the file's own syntax breaks is counted and skipped rather than failing the whole import.
- Canonical Extended JSON export is the supported path when BSON subtype and numeric precision must round-trip losslessly. **Relaxed is the default, and it is lossy for 64-bit integers by specification** — it writes one as a plain JSON number, which is inexact above 9,007,199,254,740,992, so a value the server holds exactly is already wrong in the file. Relaxed exists for readability, not for round-tripping; choose Canonical when the values have to come back exactly. Canonical→canonical round-trips, and an import reads a `$numberLong` at full precision whatever the rest of the file looks like. One exception remains even under Canonical: a Double the driver has already delivered as a whole number is written as an integer.

---

## 18. Keyboard interaction

### 18.1 How shortcuts are dispatched

- One dispatcher answers every listed shortcut, and it sees the key before the surface the key was pressed in. A shortcut therefore fires from inside a dialog, a menu, or the command palette, and none of them can hold it back.
- A command may decline the key instead of acting on it. A declined key is left completely untouched, so whatever else was listening for it still receives it — Format code on a note tab, for example, declines, and the theme editor's own save gets the key.
- A command only fires while the surface that performs it is on screen. Result-viewer shortcuts need a result grid, Run query needs a query tab, and Search sidebar needs the sidebar.
- Shortcuts are scoped. A command is either global or restricted to the sidebar, the code editor, the aggregation stage editor, a result grid, or the command palette; when two commands answer the same key, the more specific scope wins.
  - Search sidebar and Search results share the same key because their scopes never overlap: the sidebar answers it when focus is in the sidebar, the result grid when focus is in the grid.
  - Run query is deliberately silent inside an aggregation stage editor, where the same key belongs to the stage.
- Shortcuts do not fire while typing in a plain text field. The exceptions, which fire anywhere: Global search, Search sidebar, Close tab, Restore closed tab, the three zoom commands, Focus approval requests, and Escape; and the palette's own keys fire in its search box.
- Shortcuts match the physical key position rather than the character it produces, so they survive non-Latin layouts, alternate layouts, and CapsLock.
- Holding a shortcut down counts as one action, not one per repeat, but the key stays claimed for as long as it is held.
- The embedded browser's own find bar never opens: Ctrl/Cmd+F, F3, Shift+F3, Ctrl/Cmd+G, and Ctrl/Cmd+Shift+G are absorbed wherever the app has nothing to search. Inside the code editor they are left alone, because find belongs to the editor there. Any other unclaimed key keeps its normal behavior.
- A detached tab window answers the zoom commands, Format code, Run, Save favorite, Close tab and Global search; the other tab, panel, and workspace shortcuts belong to the main window.

### 18.2 Platform spelling

- Mod below means Cmd on macOS and Ctrl on Windows and Linux. Where a command's keys differ beyond that substitution, the difference is stated on its own line.
- Shortcut labels are rendered for the current operating system: macOS prints the symbols ⌃ ⌥ ⇧ ⌘ run together before the key; Windows and Linux print Ctrl, Alt, Shift joined by `+`, and name the Windows key `Win`.
- Next tab and Previous tab use a literal Ctrl on every platform, macOS included.

### 18.3 Default shortcuts

Navigation:

| Shortcut | Command | Where it applies |
|---|---|---|
| Mod+K | Global search — open the command palette | Anywhere, text fields included |
| Mod+N | New connection — open the add-connection dialog | Anywhere |
| Mod+B | Toggle sidebar | Anywhere |
| Mod+Shift+M | Open Database Map — the map of the active tab's database | Anywhere |
| Mod+F | Search sidebar — focus the sidebar search field | Focus inside the sidebar |

- Search sidebar reveals the search field if it is hidden, and selects what is already typed if it is not.

Tabs and panels:

| Shortcut | Command | Where it applies |
|---|---|---|
| Mod+W | Close tab | Anywhere, text fields included |
| Mod+Shift+T | Restore closed tab | Anywhere, text fields included |
| Mod+D | Clone tab | Query and note tabs |
| Ctrl+Tab | Next tab | The active panel |
| Ctrl+Shift+Tab | Previous tab | The active panel |
| Mod+1 … Mod+9 | Go to tab 1–9 | The active panel |
| Mod+Alt+Right | Next panel | Split layouts |
| Mod+Alt+Left | Previous panel | Split layouts |

- Close tab acts on the active panel's active tab, falling back to its first remaining tab when a rapid sequence of closes outruns the selection.
- Restore closed tab reopens the most recently closed tab into the active panel.
- Clone tab duplicates a query or a note. On any other tab type it declines the key rather than doing nothing with it — the same rule the tab's context menu follows, which offers Clone only for those two.
- Tab numbers address the tabs of the active panel in the order they appear in its strip, skipping any tab still loading. A position the panel does not have does nothing.
- Next tab and Previous tab wrap at both ends. With nothing selected yet they land on the first or the last tab respectively.
- Panel switching walks the layout's panels in left-to-right visual order and wraps at both ends, activating each panel's active tab, or its first tab when it has none. With one panel it does nothing.

Editor:

| Shortcut | Command | Where it applies |
|---|---|---|
| Mod+Enter or Mod+R | Run query | Query tabs, outside an aggregation stage editor |
| Mod+Shift+. | Stop query | Query tabs |
| Mod+Shift+E | Explain query | Query tabs |
| Alt+X | Run all statements | SQL drafts |
| Mod+Shift+R | Refresh collection | Anywhere |
| Mod+S | Format code | Query tabs, outside the theme editor |
| Mod+Shift+S | Save / update favorite | Query and note tabs |

- Refresh collection refreshes the collection focused in the sidebar, and otherwise the active query tab's collection. It works whether the sidebar is shown or hidden. From the command palette it refreshes the current query tab's collection, which its row names.
- Format code and Save / update favorite decline the key on a tab they do not apply to, so the key reaches whatever else is listening.
- Shift+Alt+F also formats, from inside the code editor only, and is not rebindable.

View:

| Shortcut | Command | Where it applies |
|---|---|---|
| Mod+= , Mod+Shift+= , Mod+numpad + | Zoom in | Any window, detached ones included |
| Mod+- , Mod+numpad − | Zoom out | Any window, detached ones included |
| Mod+0 , Mod+numpad 0 | Reset zoom to 100% | Any window, detached ones included |
| Mod+Shift+A | Focus approval requests — open the AI panel on the first request waiting for a decision | Anywhere |
| Alt+Z | Run the toast's action — such as Undo after a theme is applied | Anywhere but a text field |
| Escape | Close dialog — close open dialogs and cancel the current action | Anywhere |

- Zoom is one app-wide level: changing it in any window moves the others to match.
- Run the toast's action runs the newest toast that has an action, and declines the key when none has one.
- Focus approval requests declines the key when nothing is waiting, so it is not a key swallowed by an empty panel. While the queue is still loading it opens the panel, and the request appears there when it arrives.
- When no open surface claims it, Escape closes any open dialog and then keeps travelling, so the other things Escape cancels still see it. An open surface that claims Escape, such as a menu inside a dialog, takes the key and stops it there.

Result viewer — the table and the tree both:

| Shortcut | Command |
|---|---|
| Mod+F | Search results — filter rows |
| Mod+C | Copy cell / rows |
| Mod+A | Select all rows |
| Mod+E | Edit focused document — open it in a new tab |
| Mod+I | Toggle preview drawer |

- These apply to whichever grid has focus, so in a split each result view answers for its own data. The command palette runs them on the current tab's table or tree.
- Copy takes the selected rows when there is a selection, and otherwise the focused cell or field.
- Edit focused document asks for a focused row first when there is none, and refuses a document with no `_id`.
- They are rebindable in either view, and both views follow whatever is bound.

Command palette — while the focus is in the palette:

| Shortcut | Command |
|---|---|
| Tab | Next category |
| Shift+Tab | Previous category |
| Mod+Y | Toggle preview |
| Mod+C | Copy result — the selected row's query, code or path |
| Mod+Enter | Second action — for example Reload collections on a database |
| Mod+O | Note action — run the action of the palette's note, such as Open catalog or Retry |
| Alt+T | Next database type — then all types again |

- These keys act only while the focus is in the palette, so they can share a key with a command elsewhere: Mod+Enter is the second action in the palette and Run query outside it.
- Copy result leaves the key to the search box when part of the typed text is selected.
- A key pressed while an input method composes text belongs to the composition, Escape included.

Seven commands have no default key. They run from the command palette and can be given a key in the Keyboard Shortcuts dialog: Refresh all open connections, Open Operation Logs, Logs for current connection, Connection attempts for current connection, Failed connection attempts, Review pending changes and Export results.

### 18.4 Customizing shortcuts

- The Keyboard Shortcuts dialog lists every command grouped by category, with its title, its description, and its current keys.
- Search matches a command's title, its description, and its keys as they are printed for this platform.
- A binding is the edit control: clicking the keys starts recording, and the next combination pressed is captured. While recording, the app's own shortcuts are suspended, so any combination can be recorded. Escape cancels the recording.
- Recording replaces all of a command's key combinations with the single new one.
- A recorded combination already held by another command in an overlapping scope is flagged before saving, naming that command. Saving takes the combination away from it; a command that had no other combination is left unbound and offers to add one until it gets one.
- Two commands are reserved and cannot be rebound: Go to tab 1–9 and Close dialog. Nothing is ever taken from them, and a combination one of them holds is refused — the note names the holder and saving stays disabled, with the recorder open for another try.
- A customized binding shows a reset control that restores its default. A single control resets every binding at once.
- Bindings take effect immediately in every open window, persist per installation, and survive a restart. A change in one window keeps the bindings another window changed. An override for a command this version does not know is ignored, and kept for a later version that knows it.
- The command palette's command list offers the same commands with their current keys, restricted to the ones runnable at that moment. Global search, Escape, the tab-number family and the palette's own keys are not listed: the first is what is already open, the next two have no single action to run, and the last act on the palette itself.

### 18.5 Fixed keys outside the shortcuts list

These are not in the shortcuts list and cannot be rebound.

- A field with a suggestion list: ArrowDown and ArrowUp move through the suggestions, Enter picks the one the keys moved to and does not submit the form, and Tab or Escape closes the list. Enter with no suggestion picked does what it does in a plain field.
- Command palette: arrow keys move the selection, Enter runs the row's primary action, and Escape closes. Enter with a modifier that no palette command takes does nothing. Its other keys are in the shortcuts list.
- Tab strip: Tab reaches the strip once, arrow keys move focus along it without switching tabs, Home and End jump to the first and last, Enter switches to the focused tab, Space picks it up to move it, Delete closes it, and F2 starts a rename. Delete is ignored on a tab that cannot be closed, and closing moves focus to a neighbouring tab so the strip keeps it.
- Connection tree: arrow up and down move the cursor, right and left expand and collapse, Home and End jump to the first and last row, Enter expands or collapses the focused row, and Space opens it — the same action a double click performs.
- Table view: arrow keys move the focused cell, Tab and Shift+Tab step cell by cell and wrap onto the next row and leave the table past its first or last cell (with no focused cell, Tab moves on to the column headers' sort buttons, which keep Enter and Shift+F10), Home and End go to the first and last column, Mod+Home and Mod+End also jump to the first and last row, Shift with the up and down arrows extends the selection, Enter edits an editable value, Enter or Space expands a nested value, and Escape drops the focused cell and the selection.
- Tree view: arrow up and down move the focused row, right and left expand and collapse it, Enter expands or collapses, Shift with the up and down arrows extends an active selection, and Escape clears a selection — and otherwise passes through so the result view can leave fullscreen.
- Segmented toggles: a toggle that picks one of several options — the cluster monitor's view and refresh interval, Users and Roles, Live, History and Profiler, the profiling level, the connection dialog's method, the date helper's mode and output format, and the New theme form's base and style — takes one stop in the tab order, and the arrow keys move the choice along it and wrap at both ends. A screen reader announces each option with its selected state and its position in the set.
- Notes: Mod+E switches an active note to editing and Mod+P to preview, and neither fires while the caret is in the note or in a text field.
- Aggregation builder: Mod+Z undoes, and Mod+Shift+Z or Mod+Y redoes, a pipeline edit. A focused text field keeps its own undo: a stage editor, the collection field, the stage filter and the Lookup Helper.
- Theme editor: Mod+Z undoes, and Mod+Shift+Z or Mod+Y redoes, an edit while the focus is in the editor, and Mod+S saves.
- Operation Logs and AI Activity lists: up and down arrows move the selection, Page Down and Page Up turn the page, Down arrow in the search box moves into the list, and Escape clears the selection before it closes the window. In Operation Logs, Enter or Space checks the selected entry in select mode and picks it as a side in compare mode.
- Zoom also responds to Mod with the scroll wheel, in any window.
- Escape closes or cancels the active transient interface — a dialog, a menu, a popover, an inline edit, the command palette, a recording in the shortcuts dialog, or result fullscreen. The innermost open surface answers first: a suggestion list, select, menu or tip inside a dialog closes alone, a code editor's find box or suggestion list closes before the dialog around it, and a confirmation over a dialog closes without the dialog under it.
- A dialog with a task running, such as an import, ignores Escape and a click outside it, and its close button is disabled until the task ends. Its own Cancel button is the way out.

Assistive technology:

- The window declares its language, and the startup logo is marked decorative.
- Three landmark regions are exposed: the connection tree as a labelled navigation region, the workspace as the main region, and the status bar as a footer region. A detached window exposes its tab content as its main region. Before the first connection exists there is no tree to navigate, so the get-started screen is the main region instead.
- Small labels are cased by role: a heading above a group is set in caps, a label naming a single value keeps normal capitalization. Values, identifiers, user-entered names and MongoDB operators are never re-cased for display.

---

## 19. Application behavior, privacy, and support

- The footer provides access to application settings, updates, repository, current operations, shortcuts, themes, zoom, logs, and AI activity.
- The Monghoul button at the footer's left opens and closes Settings from anywhere on it, the version number included.
- The two footer controls that open a docked panel — the application name and the AI control — close it again when clicked a second time. A panel opened from anywhere else is closed from its own header.
- The footer's AI control opens the AI activity panel while the server is running, and the AI Access settings while it is not — with the server off the panel has nothing to show and nothing to do. It carries the number of AI requests waiting for a decision, and otherwise an unread marker cleared by opening the panel.
- Status and settings changes made in one window propagate to other open windows where relevant.
- A text field shows no list of entries typed before, so only the application's own suggestions open under a field. On Windows the window's form autofill and password saving are off too.
- Non-blocking notifications report successful, failed, informational, and warning outcomes. They rise from the bottom centre of the window, stacked newest-first.
- Failed optimistic changes roll back to the last confirmed state.
- User-facing errors offer recovery guidance where possible.
- Component failures provide a recoverable fallback with diagnostic export and support contact actions.

### 19.1 Startup and shutdown

- Launching the application shows a plain loading screen with no text until the interface is ready; it is replaced once, with no second spinner behind it. While the application upgrades its local data, for example on the first launch of a version that changes the stored data, the screen adds one line: "Upgrading your data. This can take a few minutes."
- Before an upgrade changes the local data, a backup exists. On the first launch over data of a 1.x version, the 1.x data file is the backup: the app copies it into a file of its own and never changes it. A later upgrade first writes a copy into the `backups` folder of the data folder. After a successful upgrade the three newest copies stay.
- The interface is unavailable until the local application service reports itself ready. It waits twenty seconds, or ten minutes once the data upgrade starts, and stops waiting at once when the service stops or exits. Then a full-screen message says why the application could not start. It shows the data folder with a button that opens it, and the backup when there is one.
- When an upgrade step failed, the message says the step was rolled back. After a failed upgrade, or one that ran past ten minutes, it says that starting again tries again, and gives numbered steps to restore the backup and go back to the version that wrote it. When the ten minutes ran out during the copy or the backup, no step had changed the data, so it gives no restore steps. When a later version upgraded the data, it names that version and gives the steps to go back to this one. The message follows the system light or dark setting.
- There is no retry action on that screen. The application has to be started again.
- A failure above the whole interface shows a bare message that the application could not start, with a single Reload action. It carries no diagnostics export, so that the recovery screen itself cannot fail to load.
- Only one copy of the application runs at a time. Starting a second copy focuses the window already open rather than opening another window. A link the second launch carried does nothing (§19.7). The Mac App Store build gets the same from macOS rather than from the app.
- Closing the application stops its local service, cancels running operations, closes database connections and SSH tunnels, and flushes its logs. Cleanup is given one and a half seconds; beyond that the application exits anyway.
- The local service shuts itself down if the application it belongs to is gone, so a crash leaves no background process behind.
- An unexpected background failure inside the local service is reported as an error notification that says the application is still running, rather than closing anything.
- The main window's position, size, and maximized state are restored on the next launch, and so are the windows detached in the previous session (§7.10). A position on a second display is honoured.

### 19.2 Updates

- The application can check for a new version on startup and offer to install it. The check runs shortly after launch, once per session, and only while automatic updates are enabled; the setting is on by default.
- A banner across the top of the window announces the available version and offers to install and restart. Dismissing it hides that message for the current session, and it returns on the next launch while the update is still pending. It comes back in the same session for a newer version, for an install started from the application menu, and for an install that fails.
- While an update is installing, the banner says so and offers neither dismissal nor cancellation. A failed install turns the banner into an error naming the reason and offers to retry. A check does not run while an install runs, and a check that ends during one leaves the update being installed as it is.
- On Windows the installer runs after the application closes. The local service stops before the installer starts.
- Installing an update restarts the application when it completes.
- Updates can also be checked for on demand from the application menu, which shows the installed version beside the action. The action reports checking, up to date, an available version to install, an install in progress, a failed install, or a failed check. Up to date and a failed check clear themselves after a few seconds. An available update stays, and so does a failed install, whose action installs again. A check that finds a different version clears the failed install.
- A manual check made while the startup check is still running joins it rather than starting a second one.
- **Where a package manager owns the installation, the application does not check for updates at all.** This covers the Flatpak build, whose files are read-only and whose version is moved by `flatpak update`. Neither the startup check nor the on-demand one runs, no banner appears, and the application menu says that updates come from Flatpak and offers no action. The store builds below check nothing either. Every other installation, which is the Windows installer, the macOS disk image, the Linux packages and the AppImage, checks for updates.
- The Microsoft Store and Mac App Store builds get their updates from the store. They show no update action and no status line in the application menu, and no automatic updates setting in Preferences. The app treats a Snap install the same way.
- Failed update checks are reported only on the control that asked — no notification and no dialog. A check that cannot reach the network reports a failed check.
- The first launch after an update opens the release notes as a note tab. The app's local service reads them from GitHub's public releases API, with no credential, a time limit and a size cap, and the window itself connects to nothing but the app. When the update skipped versions, the tab holds the notes of every release after the previous version up to the installed one, newest first, each under its own heading. A final release's notes cover its release candidates, so candidates are left out when their final release is in the range. Past twenty releases, the tab links to the releases page for the older ones.
- The notes are not shown again once they opened. If they cannot be fetched, the installed version is not published yet, or the tab cannot open, nothing is recorded and it is tried again on the next launch. A genuine first installation shows none, and so does a change to an older version.

### 19.3 Local services and health

- The interface talks to the app's local server on `127.0.0.1` with a token made at each start. The token travels only in a request header, live updates included, and a request with the token in its address is refused. A request from a page on a website is refused on every platform.
- The local application service and the MCP service both listen on loopback only, so neither is reachable from another machine. Both are token-authenticated.
- The local application service refuses a request whose `Host` is not `127.0.0.1`, `localhost` or `[::1]` with its own port, which stops DNS rebinding. On Windows it also refuses a request from an origin other than the app's window. On every platform it refuses a request from a page on a website. On macOS and Linux it still serves an origin that could be the app's own window, such as a custom scheme or a loopback host, and logs each such origin once.
- The MCP service refuses a browser origin other than the app's window or a loopback address before it reads the token. A request with no browser origin, which is every command-line client, needs only the token.
- A health monitor warns after repeated local-service failures, offers an app restart, and clears the warning after recovery. It probes shortly after launch and every half minute afterwards, warns only after three consecutive failed probes so a single hiccup is never reported, and retries more often while a failure stands.
- The warning names the lost service connection and offers a restart, which reloads the window and reconnects. It disappears on the first successful probe. Each window watches for itself.
- When the local service stops while the app is open, every window says so at once, without waiting for a probe: "Monghoul's background service stopped." Queries, saves and connections do not work until Monghoul restarts, and the warning says that text typed since the stop is not saved, so it can be copied first. Restart Monghoul quits the app and starts it again with a new local service. Nothing is sent to the stopped service's old address, and no change is sent again by itself. A window opened after the stop, such as a reload, shows the full-screen message instead and says to quit Monghoul and start it again. The app does not restart the local service by itself.
- The app window runs under a Content Security Policy. Scripts come only from the app, styles from the app or inline, and workers from the app or a `blob:` address. Network requests go only to the app, its IPC channel and `127.0.0.1`, and images come only from the app or a `data:` address. The release notes and a Markdown image you choose to load are read by the local service, not by the window. The interface writes each refusal to the app log as a warning.
- The local application database keeps its own disk use in check at startup: its write-ahead log is capped, and the file is compacted when it is overwhelmingly unused space. Databases that are not wasteful are left untouched.

### 19.4 Preferences

- Application preferences are available from the application menu. The empty state shown while no connection exists repeats the anonymous usage analytics switch, and has a Settings button for the rest.
- The preferences in this section are anonymous usage analytics, contextual tips, the offer to scan databases (§9.6), and automatic updates. Anonymous usage analytics is off by default, and the other three are on.
- The schema sample size is a preference of every engine: it is what an analysis in the Schema window reads, on MongoDB and SQL. The settings that only MongoDB reads stand under their own MongoDB heading, which says so: the offer to scan databases and automatic schema analysis.
- A preference that cannot be saved reverts on screen and reports the failure, rather than appearing to have been set.

### 19.5 Contextual tips

- One-time contextual tips explain features as the actions that reveal them are performed. They are on by default and can be switched off.
- A tip appears a couple of seconds after what triggered it, at the bottom of the window, and closes itself after about twelve seconds. A progress indicator shows the remaining time, and pointing at or focusing the tip holds it open.
- Only one tip is on screen at a time; a tip triggered while another is showing is dropped rather than queued, so there is no fixed order.
- A tip is shown once. Closing it, or letting it close itself, records it as seen permanently — across restarts. Switching tips off and on again does not bring back tips already seen, and there is no action that resets them.
- Tips cover the first connection, interface zoom, the editor's first open, the table and tree result views, the aggregation builder, a capped result, the command palette, saving a favorite, creating a chart, fullscreen mode, and splitting a panel.
- The offer to scan a database for its Database Map (§9.6) shows as a tip with buttons. It follows the same switch, delay and one-at-a-time rule, and it is remembered per database rather than as a seen tip.

### 19.6 Diagnostics and support

- The application menu also links to the public repository for reporting a bug or suggesting a feature, and separately to a public discussion for leaving a review of the product. The review link opens one thread, and a review is left as a comment on it. The thread says that the review may be quoted on the website. A comment is published by the person who wrote it, under their own identity, so it can be quoted elsewhere without asking them again.
- An issue report can be filed from the Logs window. It takes an optional description of what happened, downloads a diagnostics file, and offers to open a pre-filled mail to the support address, `kontsedalbohdan@gmail.com`, or to copy that address.
- The diagnostics file is saved through the system save dialog. Cancelling that dialog claims nothing and leaves the action untouched; a failed save is reported. If the address cannot be copied, the failure message states the address instead.
- Each part of a diagnostics file is collected independently: a part that cannot be read is recorded as unavailable rather than failing the whole file.
- A component failure inside the interface shows what failed in its own place, so a failed tab leaves the other tabs working, with the error and an expandable component stack, and offers to export diagnostics, mail support, retry in place, or reload the application. A part of the diagnostics the app cannot read is marked as missing in the file, and a save that fails says why under the buttons.
- A failure inside the code editor is recovered silently, retrying a small number of times, and says it is recovering while it does.
- Seven quick clicks on the footer's version copy the support details: the device ID, version, platform, theme and log file path, which support questions need. A notification says that they were copied, or why the copy failed. The first click opens or closes Settings as any click on that button does. Settings shows no button for this.
- The application log file's location is not shown in the interface. It is exportable from the Logs window and is named inside an exported diagnostics file.
- The application log records informational messages and above, including warnings and errors forwarded from the interface. It is appended to and is not rotated or pruned, and every export reads its most recent part rather than the whole file.

### 19.7 Deep links

- The application registers the `monghoul://` URL scheme.
- No `monghoul://` address does anything, and a link is ignored without an error.
- The application writes a link to its log without the part after `?`, so a value in the link never reaches the log.

### 19.8 Privacy and telemetry

- Anonymous telemetry is opt-in: it is off on a new install, and the user can turn it on from the first screen or from settings. An install from before 3.0.0 keeps its stored setting, which was on by default. Turning it off takes effect immediately, with no restart, and nothing is sent afterwards.
- Telemetry excludes personally identifiable information and records only product usage, lifecycle, operating system and version, processor architecture, app version, how the app was installed (for example a store, a Linux package, or the website installer), the days since installation, the launch count, and the active theme with whether it is light or dark, with a per-session identifier and a device identifier.
- Only an official build sends telemetry. A build made from the source code has no analytics token and sends nothing.
- The device identifier is derived from the machine and hashed before it leaves the device. When the machine's identifier cannot be read, a random identifier that the application creates once and keeps in its local database takes its place, also hashed. It is not an account, an email address, or a name.
- Telemetry never includes connection strings, names of databases, collections, tables or columns, query or SQL text, document contents or cell values, credentials, or file paths. Durations, document counts, row counts, and sample sizes are recorded as ranges rather than exact values, and error messages are recorded only as a category.
- Connection, query, write, import, export, Generate Data and Database Map events name the database type of the work, such as MongoDB, PostgreSQL or Redis.
- The events recorded are:
  - Lifecycle: `app:started`, `app:shutdown`, `app:first_run`, `app:updated`.
  - Connections: `connection:created`, `connection:tested`, `connection:opened`, `connection:deleted`, `write_protection:configured`, `atlas:linked`.
  - Queries: `query:executed`, `query:failed`, `query:cancelled`, `explain:opened`.
  - Writes: `mutation:applied` (a SQL grid's changes), `document:edited`, `document:deleted`.
  - Data movement: `export:completed`, `import:completed`, `import:failed`, `collection:copied`, `schema:analyzed`, `database_map:scanned`, `data:generated`.
  - Administration: `database:created`, `database:dropped`, `collection:created`, `collection:dropped`, `collection:cleared`, `index:created`, `index:dropped`, `validation:configured`.
  - AI access: `mcp:toggled`, `mcp:session_started`, `mcp:tool_called`, `mcp:approval_requested`, `mcp:approval_resolved`, `mcp:approval_expired`.
  - Interface: `theme:changed`, `theme:created`, `tab:created`, `tab:closed`, `favorite:saved`, `panel:split`, `window:detached`, `result:view_changed`, `chart:created`, `agg_builder:opened`, `agg_builder:stage_added` (the stage's name, such as `$match`), `cluster_monitor:opened`, `users:opened`, `preference:changed`.
  - Usage counts: `shortcut:used`, `palette:used` and `autocomplete:accepted`, one event for each distinct command or completion kind in a time window, with the count as a range.
  - Settings: `telemetry:disabled`, recorded once as the user opts out and before anything stops being sent.
- Update checks request a version manifest over the network and carry no telemetry and no personal data. The first launch after an update reads the release notes from GitHub's public releases API, also without telemetry or personal data. The local service makes that read, and it is tried again on a later launch only while the notes are not published or could not be read. Store builds read the notes too.
- A diagnostics file is written locally and is never uploaded. It carries app version, platform, connection and tab counts, the log file location, recent application logs, and recent operation-log entries including their query text and connection names — so it should be reviewed before being sent to anyone.
- Everything else the application stores — connections and their credentials, queries, tabs, themes, logs — stays on the device.
- The application ships its licence (`LICENSE`, Apache-2.0), its `NOTICE`, the third-party notices (`THIRD_PARTY_NOTICES.md`) and the Privacy Policy.
- Native window minimize, maximize, close, and drag behavior are supported.

---

## 20. Free and open source

- Monghoul is free and open source, under the Apache License 2.0 in `LICENSE`. Every feature in this document is in every build.
- The application has no account, no licence key, no trial and no in-app purchase, and it makes no licence check on the network.
- The Microsoft Store and Mac App Store builds come from the same source with the same features. A store delivers their updates, so they have no update action of their own (§19.2).
- A build made from the source code sends no telemetry, because it has no analytics token (§19.8).

---

## 21. PostgreSQL and ClickHouse

The features of PostgreSQL and ClickHouse connections are in
[`docs/features/postgresql-and-clickhouse.md`](docs/features/postgresql-and-clickhouse.md):

- §21.1 What SQL shares with the rest of the app
- §21.2 Connection profiles
- §21.3 The connection tree
- §21.4 Database Map, import, export and Schema
- §21.5 Generate Data for SQL tables
- §21.6 The SQL draft tab
- §21.7 SQL results
- §21.8 Writes and their review
- §21.9 Editing rows in the grid
- §21.10 Manual commit
- §21.11 Commands outside a transaction
- §21.12 Cluster Monitor
- §21.13 AI assistants on SQL connections
- §21.14 Operation logs for SQL
- §21.15 SQL plans

---

## 22. SQLite

The features of SQLite connections, and what they share with section 21, are in
[`docs/features/sqlite.md`](docs/features/sqlite.md):

- §22.1 The connection
- §22.2 The connection tree
- §22.3 SQL drafts and results
- §22.4 Writes and grid edits
- §22.5 Import, export, Generate Data, Schema and the Database Map
- §22.6 AI assistants and logs

---

## 23. Redis

The features of Redis and Valkey connections are in
[`docs/features/redis.md`](docs/features/redis.md):

- §23.1 The connection
- §23.2 The connection tree
- §23.3 The key browser
- §23.4 The command console
- §23.5 Server Info
- §23.6 AI assistants
- §23.7 Cluster Monitor
