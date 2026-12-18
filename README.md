<p align="center">
  <img src="design/devinpp-app-icon.png" alt="Devin++ icon" width="96">
</p>

# Devin++

### Local cost control and continuity for Devin

Devin++ is a local companion for Devin Desktop and Devin CLI. It watches local sessions, attributes token usage, enforces cost policy, waits out free-model rate limits, resumes interrupted work in priority order, and adds a small status layer inside Devin Desktop.

It is not affiliated with Cognition. It does not bypass Devin billing, permissions, model limits, or rate limits.

[中文文档](README.zh-CN.md) · [Extension API](docs/extensions.md) · [Operations](docs/operations.md)

## Why

Devin usage is easy to lose track of: local sessions do not expose a consolidated token/throughput view, free-model rate limits can interrupt otherwise healthy work, long sessions need context maintenance, and cloud automations can consume budget outside the local session you are watching.

Devin++ keeps those concerns in one local control plane instead of replacing Devin or moving work into another agent.

## What it does

- **Usage attribution**: append-only local ledgers record tokens, cache reads, TTFT, TPS, completed turns, compaction rounds, exact 10-minute token-pressure windows, and billable ACU reported by official endpoints when available. Quota snapshots are change-aware, bounded to roughly a day, and compared over a 24-hour window to measure weekly quota burn and attribute positive ACU deltas to visible cloud sessions without inventing missing data.
- **Cost policy**: daemon-issued prompts can be constrained to approved models and standard speed. The official `devin models list` catalog determines which model IDs are currently free and which context-window sizes they expose; paid or unknown IDs cannot be saved as free recovery targets. Active turns can be asked to stop through the official daemon-backed `session/load` + `session/cancel` path. `enforce` applies to sessions driven through Devin++; manual Desktop changes are surfaced rather than silently blocked. Model catalog pricing is never converted into inferred Devin dollar spend.
- **Rate-limit continuity**: interrupted sessions stay in a persistent priority queue. Before sending a recovery prompt, the daemon performs one minimal probe and uses exact reset evidence when Devin reports it.
- **Experimental cache keep-alive**: an opt-in middleware plugin can queue one visible minimal `OK` prompt for explicitly enabled watched idle free-model sessions with meaningful context near the estimated prompt-cache TTL. It is off by default and per-session because warming itself consumes rate-limit capacity.
- **Context maintenance**: the context guard uses the official `/compact` command at a configurable threshold and tracks whether work continues after compaction.
- **Live lifecycle status**: official hook events expose waiting questions, permission requests, active tool use, completion, and stale session locks without blocking Devin.
- **PED continuity runtime**: optional hook-side continuity capsules preserve mission, decisions, touched files, verification state, and git evidence across compaction. Finish Gates can require a verification command at `Stop`; Safety Shield can warn on or block risky tool calls; doom-loop detection can warn or intervene after repeated failures or edit churn.
- **Independent review and codemap**: fresh `--agent-type=review` and `--agent-type=codemap` sessions inspect a workspace without inheriting the author's context. Review reports carry severity counts and can be sent back to the source session as an explicit fix prompt.
- **Worktree fleet and model arena**: one task can run in isolated git worktrees, including 2–4 model bakeoffs from the same base commit. Runs retain branch, patch, diffstat, verification output, and cleanup safety evidence.
- **Storage hygiene, diagnostics, and memory/plan vaults**: the console audits Devin's multi-GB local storage read-only, previews removal of only dead-PID lock files and aged regular log files, inspects `memory/*.md` plus `parent_summaries/*.md`, and reads regular non-symlink `~/.devin/plans/*.md` files. The Desktop diagnostics view surfaces Devin Desktop v3.17.22 process RAM/CPU watchdog data, skills health with dry-run-first broken-symlink cleanup, bounded CLI log forensics, and explicit aggregate-only sessions.db credential scanning.
- **Desktop integration**: a restrained status strip inside Devin Desktop shows context, quota, freshness-marked 24-hour cloud ACU burn, probe state, queue state, recovery progress, repository/branch identity, unread state, ACP/renderer RAM watchdog alerts, and cancellation for unsent recovery work when Devin is launched through the included launcher. Active sessions expose a mid-turn `排队下轮` control that durably queues the next prompt instead of fighting a blocked composer. `Cmd+Shift+K` / `Ctrl+Shift+K` opens a quick-action overlay for console navigation, independent review, fresh handoff, queue-next-prompt, diagnostics, and active-session jumps. A native macOS menu bar app can show the same control-plane state outside Devin.
- **Indexed history**: local sessions can be searched with FTS5, opened as readable transcripts with tool activity, and exported as Markdown or JSON.
- **Local analytics**: project, model, tool, subagent, latency, finish-reason, and storage reports are available in the console and CLI, with CSV and Markdown export.
- **Session control**: the console can create local sessions, choose a model for steering, answer interactive questions and permission requests, rename sessions, mark them unread/read, delete them only after confirmation and a best-effort transcript backup, inspect linked plan files, and release ownership when a turn closes.
- **Mobile companion**: an opt-in Tailscale or private-LAN bridge serves the responsive console to paired devices. Pairing uses a one-time QR link and scoped device tokens.
- **Cloud budget visibility**: the daemon can directly poll official organizations, quota, and automation APIs with the local Devin credential; the console reconciles that data with visible cloud sessions and 24-hour cloud ACU deltas. Automation enable/disable actions still require the signed-in Desktop renderer and confirmation.
- **Local notifications**: macOS notifications and optional webhooks report rescue needs, rate-limit waits, recovery completion, high token velocity, and material cost risk.

## Quick start

Requirements: macOS, Devin Desktop, and Node.js 24 or newer. The runtime is verified on macOS; Windows physical runtime is currently untested.

```sh
git clone https://github.com/Till3005/devinpp.git
cd devinpp
./install.sh
```

Then verify the installation:

```sh
devinpp doctor
open /Applications/Devin++.app
open http://127.0.0.1:3426
```

`install.sh` installs dependencies, configures the launchd daemon, installs the context-guard plugin, and builds the native `Devin++.app` launcher. The launcher starts Devin Desktop with the local debugging port required for the optional Desktop status layer.

After a Devin Desktop OTA update, rerun the idempotent setup:

```sh
devinpp setup
devinpp doctor
```

If you use the separate `devin-desktop-zh` patch, rerun that project's installer before `devinpp setup`.

## Everyday commands

```sh
devinpp tui                     # terminal control plane
devinpp policy                  # show cost policy
devinpp watch <session-id>      # record a session ledger
devinpp queue list              # inspect the recovery queue
devinpp queue cancel --all      # cancel unsent recovery prompts
devinpp probe                   # explain what a probe would do
devinpp probe --yes             # send one minimal probe prompt
devinpp compact <session-id>    # explain official compaction
devinpp interrupt <session-id>  # explain best-effort turn stop
devinpp plugins list            # managed plugin catalog
devinpp install-menubar          # install native menu bar app
devinpp search devinpp --limit=5 # search local session history
devinpp export <session-id>      # export a readable transcript
devinpp analytics --storage      # inspect local index storage
devinpp ped                      # inspect PED policy and capsules
devinpp gate list                # list finish gates
devinpp chain <session-id> ...   # append one ordered chain step
devinpp handoff <session-id>     # print a fresh-session handoff brief
devinpp review .                 # run a synchronous independent review
devinpp codemap .                # build an independent codemap
devinpp fleet list               # inspect worktree fleet runs
devinpp hygiene                  # read-only Devin storage audit
devinpp memory list              # list Devin memory vault files
devinpp diagnostics [--json]     # process, skills, and log diagnostics
devinpp skills-audit [--clean --yes] # audit or remove dangling skill symlinks
devinpp secrets-audit [--json]   # aggregate-only credential-shape audit
devinpp plans list               # browse ~/.devin/plans read-only
devinpp unread <session-id> on   # mark a session unread
devinpp rename <session-id> ...  # rename through official ACP
devinpp rm-session <id> --yes    # confirmed local session delete
devinpp new --cwd=. --prompt=x   # dry-run local session creation
devinpp remote status            # inspect remote companion state
```

Most state-changing commands print a dry run first and require `--yes`. Probe and smoke tests use a minimal free-model prompt, but they still consume one free-model request.

## How it works

Devin++ runs one local daemon at `127.0.0.1:3426`. The daemon owns the append-only ledger, recovery queue, rate-limit probe state, notification state, and middleware lifecycle. The web console, CLI, xbar plugin, menu bar app, and Desktop status layer are thin clients over that state. FTS5 search and transcript reads use the local session database read-only. Interactive prompts use opaque broker handles and are validated again on the server. Browser access to local daemon data is restricted to the console itself or the injected Desktop client. Session IDs accepted by the API are constrained before they are used in ledger, export, or watcher file paths.

Desktop integration is runtime-only. Devin++ does not patch Devin Desktop for its core functionality; the optional zh localization patch is a separate project. Quota and automation data are read through official APIs using the local Devin credential when available; per-session cloud detail and write actions still use the signed-in Desktop renderer. Snapshots are cached locally with timestamps.

## Safety and limits

- Cost enforcement is not a system firewall. It covers sessions driven through Devin++ and warns about manual Desktop drift. `session/cancel` is a best-effort stop for future generation, requires official daemon mode, and does not refund tokens already consumed.
- Cache keep-alive is experimental and cannot be invisible: ACP has no cache-only ping, so warming is a real visible prompt. It can reduce cache rebuilding but can also waste rate-limit capacity if the session is not resumed.
- Devin++ loads the session through the daemon before cancelling because cancellation is connection/session scoped.
- A successful probe only proves availability at probe time; the next prompt can still hit a vendor rate limit.
- Automatic permission approval is limited to routine development tool calls. High-risk commands are rejected or left for a person.
- Compaction reduces context-pressure failure modes, but it cannot guarantee correct model behavior in every future long task.
- Official billable ACU can be zero for free or unsettled sessions. Devin++ labels that value as billable ACU rather than treating it as total usage.
- Token-pressure alerts are product heuristics: warning at 100k total or 4k output tokens in 10 minutes, critical at 250k total or 10k output. They are not vendor-published quota limits.
- The remote companion is off by default. It binds only to Tailscale or RFC1918 private addresses, uses expiring one-time pairing offers, stores only token hashes, enforces scoped routes, and limits remote creation to approved workspaces. The remote bridge speaks HTTP; Tailscale encrypts it end-to-end with WireGuard, while LAN HTTP is cleartext, so prefer Tailscale on shared networks. Mobile service-worker registration requires HTTPS or localhost, but the responsive web app works directly over Tailscale or LAN HTTP.
- The mobile companion can answer supported question and permission prompts. It can read PED, review, and fleet status within paired scopes, but it cannot use storage hygiene, memory vault, policy/gate administration, or worktree mutation routes. It is not a general remote administration interface.
- Finish Gate commands are user-configured local validation commands. They are powerful by design and are never writable through the remote bridge.
- Storage cleanup defaults to dry run. Actual cleanup removes only dead numeric-PID lock files and aged regular non-symlink log files; it never deletes `sessions.db`, WAL/SHM, summaries, versions, memory, or credentials.
- Fleet cleanup refuses dirty or unmerged worktrees unless force is explicit. Verification commands are local administrative commands and are not remote-bridge capabilities.
- There is no honest import, fork-from-turn, or turn-rewind API in the official client today, so Devin++ does not offer one.

## Development

```sh
npm ci
npm run verify
npm run release:check
npm run bench:local-index
```

`verify` is the portable check used in CI. `release:check` additionally runs local installation doctor checks and expects a macOS machine with Devin Desktop installed.

## License

MIT
