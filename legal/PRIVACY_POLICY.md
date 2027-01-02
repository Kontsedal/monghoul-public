# Privacy Policy

**Last updated:** January 1, 2027

This Privacy Policy describes how Bohdan Kontsedal ("we", "us", "our") collects, uses, and protects information when you use Monghoul ("the App"), a desktop database IDE for MongoDB, PostgreSQL, ClickHouse, SQLite and Redis, and when you visit our website at monghoul.com ("the Website").

Sections 1.1 through 1.4 describe the App. Section 1.5 describes the Website. Section 1.6 describes how the App differs when you install it from an app store or with a package manager. The two are separate: nothing you do in the App is linked to your visits to the Website.

## 1. Information We Collect

### 1.1 Data Stored Locally on Your Device

Monghoul stores all user data in a local SQLite database on your computer. This data never leaves your device except for data you let an AI assistant read: when you turn on AI access, what the assistant reads through the App's local MCP server goes to that assistant's software, as you direct, and from there wherever that software sends it.

**Locally stored data includes:**

- **Connection configurations** — server addresses, ports, SQLite file paths, authentication credentials, SSH tunnel settings, the paths of SSL/TLS certificate and key files, database filters, and write protection rules
- **Workspace state** — tab content, query code, query results, panel layouts, window positions, sidebar preferences
- **Saved queries and favorites** — query code, names, descriptions, and usage timestamps
- **Operation history** — query logs, export/import records, execution durations, and error messages
- **Catalog cache** — the names of the databases, schemas, tables, collections and other objects listed from your connections, so that search works without asking the server again
- **Themes** — custom theme configurations
- **MCP server settings** — enabled state, authentication token, port, and which connections an AI assistant may reach

**We do not have access to your locally stored data.** Connection credentials, queries, database contents, and file paths remain entirely on your device.

**Diagnostics file.** When you report an issue from the Logs window, the App saves a diagnostics file to a location you choose. The App never uploads it. It contains recent application logs and recent operation-log entries, including query text and connection names, so review it before you send it to anyone.

### 1.2 No Telemetry

Since version 3.1.0, the App has no telemetry. It sends no usage events, no crash reports and no device identifier, to us or to any analytics service. There is no switch to turn telemetry on, because the App no longer contains the code that sent it.

### 1.3 Versions Before 3.1.0

Versions before 3.1.0 could send anonymous usage events to Mixpanel, a third-party analytics service. It was off on a new installation from version 3.0.0. Versions before 3.0.0 had it on by default, and an update to 3.0.0 kept that setting. An older version that you still use can send those events while its switch is on. To stop them, turn off "Anonymous usage analytics" in the App's Settings, or update to version 3.1.0 or later.

The events held no query text, no names of databases, collections, tables or columns, no document contents, no credentials and no file paths. They carried a one-way hash of the device's system identifier, or of a random identifier, and never a name or an email address.

### 1.4 Auto-Update Checks

The App checks for updates by requesting a version manifest from GitHub (`github.com`) shortly after it starts, while automatic updates are on, and when you check for updates from the application menu. This request includes only standard HTTP headers (IP address, user agent). No personal data is sent during update checks.

After an update, the App also reads the release notes from GitHub's public releases API (`api.github.com`), to show what changed. It reads them on the first launch after the update, and on later launches only while the new version's notes are not yet published or could not be read. This request also carries only standard HTTP headers, and no personal data.

### 1.5 The Website (monghoul.com)

The Website uses two analytics services. They answer different questions and they are treated differently, because only one of them stores anything in your browser.

**Cloudflare Web Analytics (no consent needed).** Every visit is counted by Cloudflare Web Analytics. It sets no cookie, stores nothing in your browser, and does not identify you or follow you to other sites. It records the page you viewed, the referring site, your device type, browser and operating system, page load times, and a country derived from your IP address. We rely on legitimate interest for this, because it cannot identify you.

**Google Analytics (consent required).** Google Analytics 4 runs only after you accept it. On your first visit it loads with storage denied under Google Consent Mode, which means no `_ga` cookie is written and no identifier is stored:

- **If you accept**, Google Analytics sets cookies named `_ga` and `_ga_<property>`, which expire after two years. They give you a random identifier so that repeat visits within a session are counted as one visitor rather than several.
- **If you decline**, storage stays denied. Google receives a page-view signal with no identifier and no cookie.
- **Either way**, we store your answer in your browser's local storage under `monghoul.analytics-consent`. That single entry is what stops the prompt from asking again, so it is set even when you decline.

Google Analytics receives the page you viewed, the referring site, your approximate location, and your device and browser. Google derives the approximate location from your IP address and does not store the IP address in Analytics. We do not enable Google Signals, advertising features, or remarketing, so this data is not used to build an advertising profile.

**Changing your answer.** Select "Cookie settings" at the bottom of any page. Withdrawing consent stops any further data being sent and clears the cookies on your next visit. You can also block or delete these cookies in your browser at any time, and the Website works the same.

**We do not sell or share this data.** No account is required to read the Website, and we do not ask for one.

### 1.6 App Store and Package Manager Versions

If you install Monghoul from the Mac App Store or the Microsoft Store, or with Flatpak or Snap, that store or package manager updates the App, so the App does not check GitHub for updates (Section 1.4). It still reads the release notes from GitHub after an update, as Section 1.4 describes.

## 2. How We Use Information

- **Usage events from versions before 3.1.0** — to understand feature usage and improve the App (see Section 1.3)
- **Update checks** — to notify you of new versions

## 3. Third-Party Services

| Service | Purpose | Data Shared | Privacy Policy |
|---|---|---|---|
| **Mixpanel (versions before 3.1.0 only)** | Anonymous usage events, while the switch is on | Anonymous events with a hashed device identifier (see Section 1.3) | mixpanel.com/legal/privacy-policy |
| **GitHub** | Auto-update version checks and release notes | Standard HTTP request headers | docs.github.com/en/site-policy/privacy-policies |
| **Apple (Mac App Store version)** | App distribution and updates | Handled by Apple directly | apple.com/legal/privacy |
| **Microsoft (Microsoft Store version)** | App distribution and updates | Handled by Microsoft directly | privacy.microsoft.com/privacystatement |
| **Google Analytics** | Website analytics, after you accept (see Section 1.5) | Page viewed, referring site, approximate location, device and browser | policies.google.com/privacy |
| **Cloudflare** | Website hosting and cookieless analytics (see Section 1.5) | IP address and standard HTTP request headers, page viewed, referring site, device, browser and operating system, country, page load times | cloudflare.com/privacypolicy |

**User-configured services:** The App connects to the database servers (MongoDB, PostgreSQL, ClickHouse and Redis), SSH servers, and authentication services (LDAP, Kerberos, AWS, and OpenID Connect identity providers) that you configure, and opens the SQLite files that you select. When you link a MongoDB Atlas account to a connection, the App also calls the MongoDB Atlas Administration API with the credentials you supply. When you choose Load on a remote image in a Markdown preview, the App reads that one image from its address, with no cookie or credential; the App never loads a remote image without that choice. These connections are initiated by you and governed by the respective service providers' policies.

## 4. Data Storage and Security

- All user data is stored locally in an SQLite database on your device
- Connection passwords and credentials are stored encrypted in the local database. The encryption key is held by your operating system's credential store (Keychain on macOS, Credential Manager on Windows, Secret Service on Linux) and is not kept in the database, so a copy of that file cannot be read on another device. Where no credential store is available, the key is derived from the application's own data instead, which is weaker; the application states which of the two is in use
- A password written into a connection string, including one supplied as an option such as `proxyPassword` or `tlsCertificateKeyFilePassword`, is taken out of the string before it is stored and is encrypted with the other credentials
- Query text, saved queries and stored query responses are not encrypted, so a credential typed into the query editor is stored as written
- We still recommend enabling your operating system's disk encryption
- No user content (queries, documents, credentials) is stored on our servers
- Usage events that versions before 3.1.0 sent to Mixpanel are anonymous and cannot be linked to any individual

## 5. Data Retention

- **Local data** — retained on your device until you delete it or uninstall the App
- **Usage events from versions before 3.1.0** — retained by Mixpanel according to their data retention policies

## 6. Your Rights

- **Stop usage events from an older version** — turn off "Anonymous usage analytics" in its Settings, or update to version 3.1.0 or later
- **Delete local data** — uninstall the App or delete its data directory from your system's application data folder
- **Data portability** — your local database is a standard SQLite file that you can back up or inspect at any time

For users in the European Economic Area (EEA), you may have additional rights under GDPR including the right to access, rectification, erasure, and data portability of personal data processed by our third-party provider (Mixpanel). Contact us to exercise these rights.

## 7. Children's Privacy

Monghoul is not directed at children under 16. We do not knowingly collect information from children.

## 8. Changes to This Policy

We may update this Privacy Policy from time to time. The "Last updated" date at the top reflects the most recent revision. Continued use of the App after changes constitutes acceptance of the updated policy.

## 9. Contact

If you have questions about this Privacy Policy, contact us at:

**Email:** kontsedalbohdan@gmail.com
