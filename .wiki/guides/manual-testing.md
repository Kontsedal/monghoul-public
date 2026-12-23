---
title: Manual Testing Guide
type: guide
covers:
  - src/renderer/features/modals/system/mcpModal/mcpModal.view.tsx @cab7a8122c97
  - src/renderer/features/aiActivity/mcpActivityDrawer.view.tsx @8431e685cfc8
  - src/renderer/features/modals/system/mcpModal/permissionTierCopy.ts @e2b732d328b7
  - src/renderer/features/sidebar/providerTrees/sidebar.listActions.ts @7fb4b81bedaa
  - src/renderer/components/updateBanner/index.tsx @db6f5c6e5e89
edges:
  - {type: related, target: client-architecture.md}
last_verified: 2026-12-22
confidence: high
---
# Manual Testing Guide

This page lists what a person checks by hand before a release. No automated suite can reach these
features, because they depend on Tauri-only APIs, native system dialogs, real installers, hardware
or network conditions.

The trap: a check belongs here only when a test cannot reach it, so do not add one because its test
is missing. The harness of `tests/clientIntegration/` fakes the platform capabilities at the
`ctx.deps` seam. So the app-side half of a native flow, what happens once a path comes back from a
file dialog, is covered there. What stays manual is the dialog itself.

---

## File Import / Export

No automated suite can open a native file dialog (`@tauri-apps/plugin-dialog`).

### Import

| Test | Steps | Expected |
|---|---|---|
| Import JSON file | Right-click collection → Import into Collection → select JSON file → Import | Documents appear in collection |
| Import CSV file | Same flow → select CSV → configure delimiter, headers → Import | Documents created with correct fields |
| Import NDJSON file | Same flow → select NDJSON file → Import | Line-delimited docs imported |
| Import Excel file | Same flow → select .xlsx → Import | Rows converted to documents |
| Import with upsert | Select "Upsert" write strategy → Import file with existing `_id` values | Existing docs updated, new docs inserted |
| Import with drop | Select "Drop & Insert" → Import | Collection cleared first, then docs inserted |
| Database-level import | Right-click connection → Import Database → select directory | All collections imported from directory |
| Stop on error toggle | Import file with invalid doc, "Stop on First Error" checked | Import stops at first error, shows error toast |

### Export

| Test | Steps | Expected |
|---|---|---|
| Export JSON | Right-click collection → Export Collection → JSON format → choose file → Export | .json file created with all documents |
| Export CSV | Same → CSV format → Export | .csv with headers and data |
| Export Excel | Same → Excel format → Export | .xlsx file created |
| Export EJSON | JSON with "EJSON Mode" set to Canonical | BSON types preserved (`$oid`, `$date`, etc.) |
| Export with filter | Set filter `{"active": true}` → Export | Only matching documents in file |
| Export gzip compressed | Enable gzip option → Export | .json.gz file created |
| Export NDJSON | JSON with "NDJSON" format → Export | One JSON per line |
| Database-level export | Right-click database → Export Database → choose directory | All collections exported |
| Result export JSON | Execute query → click export dropdown → JSON | Query results saved as JSON file |
| Result export CSV | Same → CSV | Query results saved as CSV |
| Result export Excel | Same → Excel | Query results saved as .xlsx |

### Collection Copy (MongoDB to MongoDB)

| Test | Steps | Expected |
|---|---|---|
| Copy collection | Right-click collection → Export → MongoDB destination → select target | Documents copied to target |
| Copy with indexes | Enable "Copy indexes" → Export | Indexes replicated on target |
| Upsert mode | Select "Upsert" write mode | Existing docs updated by `_id` |
| Cross-connection copy | Select different connection as target | Data transferred between servers |
| Drag-to-copy | Drag collection onto another database in sidebar | Copy modal opens with pre-filled destination |

---

## Tab Detaching (Floating Windows)

Requires Tauri's `WebviewWindow` API.

| Test | Steps | Expected |
|---|---|---|
| Detach tab | Right-click tab → Open in New Window | Tab opens in separate window |
| Reattach tab | In detached window, click reattach button | Tab returns to main workspace |
| Detached window persistence | Detach tab, close and reopen app | Detached window restored at same position |
| Multiple detached windows | Detach 3 different tabs | All open in separate windows |
| Detached window close | Close the detached window via window controls | Tab removed or returned to main |

---

## Authentication Methods

Requires specific Docker containers and credentials.

| Test | Steps | Expected |
|---|---|---|
| SCRAM-SHA-1 | Create connection with SCRAM-SHA-1, provide username/password → Test | Connection successful |
| SCRAM-SHA-256 | Same with SCRAM-SHA-256 | Connection successful |
| X.509 certificate | Security tab → X.509 → provide cert path → Test | Connection successful |
| LDAP | Security tab → LDAP → provide LDAP credentials → Test | Connection successful |
| Kerberos | Security tab → Kerberos → provide service name → Test | Connection successful |
| AWS IAM | Security tab → AWS IAM → provide access key/secret → Test | Connection successful |
| Invalid credentials | Enter wrong password for any auth method | "Authentication failed" error |

---

## SSL / TLS Connections

| Test | Steps | Expected |
|---|---|---|
| Enable TLS | Security tab → enable TLS → Test Connection | Connects over TLS |
| Custom CA certificate | Provide CA cert path → Test | Verifies server certificate |
| Allow invalid certs | Enable "Allow invalid SSL certificates" → connect to self-signed | Connection successful |
| TLS with auth | Combine TLS + SCRAM auth → Test | Both work together |

---

## SSH Tunneling

Requires SSH server container.

| Test | Steps | Expected |
|---|---|---|
| SSH tunnel with password | Security tab → enable SSH → host/port/user/password → Test | Connection through tunnel |
| SSH tunnel with key | Provide private key file path → Test | Connection through tunnel |
| Tunnel lifecycle | Connect, run queries, disconnect, reconnect | Tunnel managed automatically |

---

## Replica Set Connections

| Test | Steps | Expected |
|---|---|---|
| Connect to replica set | Advanced tab → Replica Set → name=rs0 → Test | Connects to replica set |
| Read preference selector | After connecting, read preference dropdown appears in toolbar | Can select primary/secondary/nearest |
| Read preference execution | Select "secondary" → run query | Query routed to secondary |

---

## Native Window Controls

| Test | Steps | Expected |
|---|---|---|
| Minimize | Click minimize button | Window minimizes |
| Maximize | Click maximize button | Window fills screen |
| Close | Click close button | App closes after the waiting saves are done. With an open transaction that wrote, it asks first ("Quit and roll back") |
| Drag region | Drag the title bar area | Window moves |
| Restore from maximize | Click maximize again | Window returns to original size |

---

## Hover Preview Cards

Timing-sensitive mouse interactions.

| Test | Steps | Expected |
|---|---|---|
| Connection hover | Hover over connection in sidebar for 600ms | Card shows host, DB count, auth method, topology |
| Collection hover | Hover over collection | Card shows doc count, data size, schema status |
| Database hover | Hover over database | Card shows collection count, data size, storage size |
| Index hover | Hover over index | Card shows key fields, flags, size, access ops |
| Indexes folder hover | Hover over Indexes folder | Card shows total size, access ops, index list |
| Schema node hover | Hover over Schema node | Card shows sample size, field counts |

---

## Auto-Updater

| Test | Steps | Expected |
|---|---|---|
| Update banner | When new version available, banner shows at top | Shows version info and update button |
| Install update | Click "Update & Restart" | Downloads and installs update |

---

## Clipboard Operations (Tauri)

Some clipboard operations use `navigator.clipboard` with Tauri fallback.

| Test | Steps | Expected |
|---|---|---|
| Copy document | Right-click doc → Copy Document | JSON in clipboard |
| Copy value | Right-click field → Copy Value | Field value in clipboard |
| Copy path | Right-click nested field → Copy Path | Dot-notation path copied |
| Copy query from logs | Open log detail → Copy Query | Query code in clipboard |
| Export logs to clipboard | Click Export in logs modal | Filtered logs copied as JSON |

---

## Drag-to-Copy Collections/Databases

Complex DnD interactions between tree nodes.

| Test | Steps | Expected |
|---|---|---|
| Drag collection to database | Drag a collection onto a different database | Copy Collection modal opens with pre-filled source/destination |
| Drag collection cross-connection | Drag a collection onto a database in a different connection | Modal with cross-connection copy options |
| Drag database to connection | Drag a database onto another connection | Copy Database modal opens |

---

## Sticky Scroll Headers

| Test | Steps | Expected |
|---|---|---|
| Connection sticks | Scroll down in long sidebar | Connection header sticks to top |
| Database sticks | Scroll within expanded connection | Database header sticks below connection |
| Shadow appears | Scroll content under header | Subtle drop shadow visible |

---

## Zoom

| Test | Steps | Expected |
|---|---|---|
| Ctrl+= zoom in | Press Ctrl+= | UI scales up |
| Ctrl+- zoom out | Press Ctrl+- | UI scales down |
| Ctrl+0 reset | Press Ctrl+0 | Zoom returns to 100% |
| Ctrl+Scroll | Hold Ctrl and scroll wheel | Zoom in/out smoothly |
| Zoom persists | Set zoom level, reload app | Same zoom level restored |

---

## MCP Server

| Test | Steps | Expected |
|---|---|---|
| Start AI access | Footer → AI pill → gear → "AI Access" panel. First run: choose what it can reach, then press "Start AI access". Later: the "AI access" switch | MCP server starts on the configured port, and the address and token appear |
| Regenerate token | Click Regenerate next to Auth Token | New token created and copyable |
| Permissions | AI Access panel → Permissions | "Looking at things" reads "Always allowed". "Changing the workspace", "Deleting things in Monghoul" and "Reaching your databases" are Ask first / Allow, and choosing Allow for "Reaching your databases" shows a warning |
| Approval card | "Reaching your databases" = Ask first → have the AI call a database tool (`mongodb_collection_copy`) | The AI Activity drawer opens with the call in its "Waiting for you" queue, with a countdown. Approve returns the real result on the AI's original call; "Don't allow" tells it the decision |
| Query review | "Reaching your databases" = Ask first → have the AI call `query_execute` | A tab opens with a review banner. Edit the code first: Approve & Run runs what is on screen, "Don't allow" leaves the tab open as an ordinary tab |
| Approval expiry | Raise an approval and leave it (shrink the TTL with `MONGHOUL_MCP_APPROVAL_TTL_MS`) | It auto-rejects, the banner swaps to "This request timed out — nothing was run", and the AI is told |
| Activity panel | Footer → AI pill | Drawer opens: waiting queue, live feed, connected-client count, gear to settings |
| AI activity history | Footer → AI pill → "View all activity" | Every tool call listed with outcome, risk, approval decision and latency. A call the tool itself failed is NOT green |
| AI attribution | Have the AI open a tab and send a toast, then run a query | Tab strip and detached titlebar carry an AI badge, the toast carries an AI marker, and the operation log row shows an AI chip that the Source filter can isolate |
| Reads never ask | "Reaching your databases" = Ask first → have the AI call `profile_list` | Runs immediately, no card |

---

## Error Boundaries

| Test | Steps | Expected |
|---|---|---|
| Component crash recovery | Trigger a component error | Fallback UI with "Export Diagnostics" button |
| Export diagnostics | Click Export Diagnostics | JSON bundle downloaded with error + logs |

---

## Server Health Monitor

| Test | Steps | Expected |
|---|---|---|
| Server disconnect | Kill the sidecar server | "Server connection lost" banner appears within about 40 s, after three failed probes |
| Server recovery | Restart the sidecar | Banner auto-hides |
| Restart button | Click the button on the banner: Restart App, or Restart Monghoul when the shell reported that the sidecar exited | App restarts |

---

## Cluster Monitoring

| Test | Steps | Expected |
|---|---|---|
| Open monitor | Right-click connection → Cluster Monitor | Monitor tab opens with metrics |
| Metrics update | Wait for poll interval | Numbers update in real-time |
| Operations view | Switch to Operations tab | Current operations listed |
| Kill operation | Click Kill on a running op → Confirm | Operation killed |
| Profiler mode | Switch to Profiler → select database → enable profiling | Profiler data appears |
| Pause/resume | Click Pause → Resume | Polling stops and restarts |

---

## Contextual Tips

| Test | Steps | Expected |
|---|---|---|
| First-time tips | Fresh install, first time using a feature | Tip bar appears at bottom |
| Auto-dismiss | Wait 12 seconds | Tip disappears |
| Disable tips | Footer → "Monghoul vX" → uncheck "Show contextual tips" | No more tips appear |

---

## Telemetry

| Test | Steps | Expected |
|---|---|---|
| Switch off | Footer → "Monghoul vX" → uncheck "Anonymous usage analytics" | No analytics sent |
| First launch prompt | Fresh install | Welcome screen with the analytics checkbox unticked |
