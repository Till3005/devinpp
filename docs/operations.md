# Operations guide

This guide covers routine operation of a local Devin++ installation.

## Health check

```sh
devinpp doctor
```

A healthy installation reports the Node.js runtime, bundled Devin CLI, context-guard plugin, official compaction threshold, background daemon, web console, Desktop debugging endpoint, launcher, optional xbar plugin, and any separately installed localization patch.

The web console is local-only:

```text
http://127.0.0.1:3426
```

## Starting Devin Desktop

Use the generated launcher when you want the optional Desktop status layer:

```sh
open /Applications/Devin++.app
```

The launcher starts the stock Devin executable with `--remote-debugging-port=9222`. Opening the original `Devin.app` directly does not enable that local integration.

## Devin Desktop updates

Devin Desktop OTA updates can replace the launcher integration and any separately installed localization patch. Recovery is intentionally repeatable:

```sh
cd /path/to/devin-desktop-zh && bash install.sh   # only when that patch is installed
cd /path/to/devinpp && devinpp setup
devinpp doctor
open /Applications/Devin++.app
```

`devinpp setup` is idempotent. It reinstalls the daemon, plugin, CLI shim, and launcher without deleting user configuration or session ledgers.

`devinpp service install` and `devinpp service restart` also reconcile the fixed daemon port. An orphaned `devinpp` daemon that owns the port is stopped so launchd can take ownership; a foreign process on the port makes the command fail instead of pretending the restart succeeded.

## Menu bar app

```sh
devinpp install-menubar
```

Builds and installs the native `Devin++ Menu.app` menu bar companion. It reads the local daemon state. It does not replace the web console or inject into Devin Desktop.

## Indexed history, transcripts, and analytics

```sh
devinpp search <query...> [--limit=20] [--role=user|assistant] [--project=TEXT] [--json]
devinpp export <session-id> [--format=md|json] [--out=PATH]
devinpp analytics [--projects|--tools|--subagents|--storage|--json]
```

Search reads the local session index and uses FTS5 when available, with a LIKE fallback. Export writes a readable Markdown or JSON transcript. Analytics reports local project, tool, subagent, latency, and storage attribution. These commands are read-only unless `--out` is used to choose an export file.

## Create a session

```sh
devinpp new --cwd=/path/to/project --model=swe-2-1-high --prompt="first instruction"
```

Without `--yes`, the command prints the planned action and spends nothing. With `--yes`, Devin++ creates a real session through the official local API path. Cost policy still applies. Remote creation is narrower and can use only approved discovered workspaces.

## PED, chains, review, fleet, and storage hygiene

```sh
devinpp ped
devinpp shield [off|warn|protect|audit]
devinpp gate list
devinpp gate set --cwd /path/to/project --cmd "npm test"
devinpp mission <session-id> --set "mission"
devinpp chain <session-id> "next step prompt"
devinpp handoff <session-id> [--run]
devinpp review [/path/to/project] [--base REF]
devinpp codemap [/path/to/project]
devinpp fleet list
devinpp hygiene [--days 14] [--clean] [--yes]
devinpp memory list
```

PED hooks can maintain continuity capsules across compaction, enforce user-configured Finish Gates at `Stop`, warn or block risky tool calls through Safety Shield, and detect repeated failure/edit-churn loops. Chain items are durable ordered prompts for one session. Automatic chain dispatch is suppressed while that session is active, waiting for input or permission, or blocked by a finish gate.

Independent review and codemap runs create fresh sessions. They do not edit the target repository. Sending findings back for repair is a separate explicit prompt.

Fleet runs execute in isolated git worktrees. Dirty or unmerged worktrees require explicit force for removal. `spawn`, `arena`, `verify`, and `remove` are local-only administrative capabilities.

`devinpp hygiene` is read-only by default. `--clean` prints a dry-run preview; `--clean --yes` deletes only dead-PID lock files and aged regular log files. The memory commands are read-only.

The web console exposes these surfaces under the **强化** tab. The same safety boundary applies there: local administration stays local, while paired remote devices receive only their granted read/steer/create/approve scopes.

## Desktop diagnostics and local session controls

```sh
devinpp diagnostics [--secrets] [--json]
devinpp skills-audit [--clean] [--yes] [--json]
devinpp secrets-audit [--json]
devinpp plans [list | show <name> | session <session-id>] [--json]
devinpp unread <session-id> [on|off]
devinpp rename <session-id> <title...>
devinpp rm-session <session-id> --yes
```

The **强化 → 桌面诊断** view is local-only and covers the Devin Desktop v3.17.22 process RAM/CPU watchdog, skills provider health, dry-run-first dangling-symlink cleanup, bounded CLI log forensics, and an explicit sessions.db credential-shape scan. Credential output is aggregate counts plus non-secret session IDs only; raw secret text is never returned. **强化 → 存储与记忆** additionally includes the read-only Plan Vault for regular non-symlink `~/.devin/plans/*.md` files.

Local sessions carry cached repo/branch badges and unread state in the console and Desktop HUD. While a local turn is active, use the HUD or detail-card `排队下轮` control to append a durable `/api/chain/add` follow-up instead of relying on the busy Desktop composer. Rename and unread are available to appropriately scoped remote-steer clients; delete, plans, diagnostics, and cleanup remain local-only.

These runtime paths are verified on macOS. Windows physical runtime is currently untested.

## Remote companion

```sh
devinpp remote status
devinpp remote enable [--mode=tailscale|lan] [--host=IP] [--port=3427]
devinpp remote pair [--scopes=read,steer,create,approve] [--label=Phone]
devinpp remote devices
devinpp remote revoke <id|--all>
devinpp remote disable
```

The remote bridge is off by default. The remote bridge speaks HTTP; Tailscale encrypts it end-to-end with WireGuard, while LAN HTTP is cleartext, so prefer Tailscale on shared networks. Mobile service-worker registration requires HTTPS or localhost, but the responsive web app works directly over Tailscale or LAN HTTP. It refuses loopback, wildcard, link-local, malformed, and public bind addresses in normal operation. Pairing links expire and can be redeemed once. Device tokens are stored only as SHA-256 hashes in a `0600` local file. Read, steer, create, and approve scopes are checked server-side. Local administration routes remain unavailable to remote devices.

## Verification before distribution

```sh
npm run release:check
npm pack
```

`npm pack` output is a distribution artifact and should not be committed. Use `npm run verify` for portable CI and development checks.

## Operational limits

- Official billable ACU can be zero for free or unsettled sessions.
- Each probe consumes one minimal free-model request.
- High-risk shell operations are not automatically approved.
- Cost enforcement cannot prevent a person from manually changing model settings in Devin Desktop; the UI surfaces that drift instead.
