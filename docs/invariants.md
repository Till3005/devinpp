# Operational invariants

This catalog records the rules that keep Devin++ safe when sessions, quota, and local state change underneath it. Each invariant has the strongest check currently available. “Property” means generated cases; “regression” means a fixed example; “unproven” means the rule still depends on review and runtime evidence.

| Area | Invariant | Current check |
| --- | --- | --- |
| Quota history | A partial trailing JSONL write must not cause the next valid snapshot to be discarded. | regression |
| Quota burn | Samples from different weekly reset cycles are never averaged together. | regression + property |
| Quota burn | Counter decreases suppress projection instead of being treated as negative burn. | regression + property |
| Quota burn | Linear exhaustion estimates age toward zero and never cross an official weekly reset. | regression + property |
| Ledger reads | Appending valid JSONL, including split UTF-8 and unterminated final lines, never loses already readable events. | regression + property |
| Ledger reads | Rewrite or truncation invalidates cached incremental reads. Atomic replacement changes the inode; truncation changes size. Ledger files are otherwise append-only, so arbitrary in-place rewrite is outside the cache contract. | regression |
| Ledger summaries | A cached computed summary is stored only when the ledger version is unchanged before and after reading, so a concurrent append cannot bind old totals to a new version. Time-windowed ledger attribution derives from stop rows captured in that same snapshot. | regression + bounded TLA+ model |
| Local session cache | Cached SQLite session rows invalidate when the database or WAL changes. | regression |
| Passive SQLite rows | `message_nodes` is not an immutable append-only table: the local schema maintains an update trigger for `chat_message`, and the official binary contains replace-style insertion for message nodes. Incremental metric caches keyed only by row count or maximum row id are therefore unsound. | counterexample evidence |
| Token usage | `input_tokens` response dimensions are uncached input; cached input is additive rather than a subset. Cache hit rate is `cache/(input+cache)`, while TPS weighting uses the final streamed output rather than cumulative multi-call output. | regression + real fixture evidence |
| Model catalog | Free/paid model decisions use exact official `devin models list` entries. Prefix matching is not evidence because lightweight and lightning/paid variants share prefixes; unavailable or unknown catalogs fail closed for cost-sensitive automation. | regression + property + live CLI smoke |
| Model catalog | Cost-policy enforcement bypasses the local catalog cache, so a model that stops being official free cannot remain approved because of a stale one-hour UI cache. | regression |
| Rescue queue | Cancellation before `session/prompt` prevents the prompt; cancellation cannot claim success after submission. | regression |
| Rescue queue | A rate-limited unsent retry becomes cancellable again. | regression |
| Rescue queue | Future higher-priority items never starve currently due lower-priority work; dispatch selection chooses only among due pending items. | regression + property |
| Rescue queue | A slow probe must not bind dispatch to a stale candidate; after the probe finishes, the daemon reselects the current highest-priority due item and never sends a cancelled/stale item merely because it started the probe first. | integration regression |
| Rescue queue | Manual and automatic dispatches are globally serialized; starting a different rescue while one is already running is a conflict, not an overlapping prompt spend. | integration regression |
| Probe evidence | Empty, cancelled, incomplete, or stale probe output is never availability evidence. | regression |
| Reset-time parsing | Exact UTC reset evidence wins over rounded relative text, and the CLI/probe parser agrees with Desktop notification ingestion across generated English/Chinese relative and absolute formats. | regression + generated parity |
| Desktop reset evidence | A visible notification is anchored when first ingested; the same notification text cannot keep moving the reset deadline forward while it remains in the notification center. Identical text within 24h is ignored as duplicate evidence because probes remain the authoritative recovery check. | regression |
| Cache keepalive | Warming requires explicit per-session opt-in, watched idle state, a free model, meaningful context, and low queue priority. Any pending or recent keepalive suppresses another regardless of queue ordering. | regression + property |
| Cloud billing | Missing counters are unknown, never zero; counter decreases exclude a session from positive burn totals. | regression |
| Official cloud polling | Direct quota/automation polling uses the local Devin credential only in memory, never logs or persists it, discovers a single organization or refuses to guess across multiple organizations, and treats the API as read-only evidence. | unit + live read-only smoke |
| Model usage attribution | Usage is grouped only by exact model/catalog identity; unknown or uncatalogued models stay unknown and are never treated as free or zero-cost. Aggregated counts are model calls: passive rows count assistant messages and ledger fallback uses `agent_messages` response dimensions when present. `modelUsage24h` uses only rows/events inside a single trailing-24h cutoff; invalid or missing event times are excluded from that window. | integration regression |
| Passive attribution overlap | Passive assistant-message metrics may overlap ledger turns, but their `metadata.generation_model` is per-message evidence. Model aggregation prefers exact passive per-model rows, while unknown-only passive rows must not hide known ledger attribution. | regression + integration |
| Passive model attribution | Assistant rows carry `metadata.generation_model`; passive SQLite usage is grouped by that exact per-message model before ledger fallback. Passive input is per model call and may re-count context across tool calls, so it is observational token pressure rather than invoice-grade usage. | regression + integration |
| Indexed local session reads | Per-session SQLite reads are cached behind file signatures; recently active sessions are refreshed because message rows can update in place. | regression |
| Passive metrics cache | Idle sessions reuse sound cached metrics. Sessions active within 300 seconds are fully re-read so in-place `chat_message` updates cannot hide token or finish-state changes. | regression |
| Live lifecycle hooks | All 8 official hook events map to session status. Session ownership uses the session-lock PID rather than an ephemeral `sh` parent PID. Dead PIDs and TTL expiry release stale status, starting states expire after 5 minutes, working states older than 10 minutes become stale, and hook execution always exits zero without blocking Devin. | regression + integration |
| FTS5 search and transcripts | Arbitrary query punctuation is quoted before FTS5 use. Reads use the local database read-only, previews are bounded, and transcript paths are workspace-relative. | regression + integration |
| Interaction broker | Questions and permissions use opaque `inter_*` handles. Raw ACP option IDs are not exposed as durable API truth. Server-side schema validation is repeated before resolution, and `session/close` releases turn ownership. | regression + integration |
| Remote companion bridge | Remote access is off by default and can bind only to Tailscale or RFC1918 private addresses. Pairing offers are one-time and expire. Devices store SHA-256 token hashes in a `0600` file. Route scope checks fail closed, remote creation is limited to approved workspaces, and authentication and write rate limits apply. | regression + integration |
| Browser boundary | Cross-origin browser pages cannot read or mutate the loopback daemon without an allowed origin or token. | regression |
| Middleware ticks | A slow or throwing middleware tick cannot block or re-enter the daemon scheduler. | regression |
| Session interruption | Cross-process cancel must load the target session through the official daemon before `session/cancel`. | regression |
| Desktop sidebar rows | `textContent` is not semantic sidebar truth: shine animation duplicates visible status text and `sr-only` nodes add a second accessible label. Cloud session titles/statuses must prefer structured row children before heuristic text parsing. | regression + live Desktop capture |
| Injected payload escaping | `HUD_PAYLOAD` is a nested JavaScript template literal; regex whitespace must be escaped in the TypeScript source so the evaluated payload still contains `\s`. An unescaped `/s+/g` corrupts notification text instead of collapsing whitespace. | regression |
| PED mission capsule | Capsule updates must preserve fields omitted by the caller; path and session identifiers remain constrained, and shield audit reads are bounded. | regression + integration |
| Prompt chains | Chain items dispatch strictly in per-session FIFO order. A failed or still-pending earlier step blocks later steps, and automatic dispatch is suppressed while the session is active, waiting, or finish-gate blocked. | regression + integration |
| Independent review | Review/codemap execution uses a fresh ACP session rather than the author's session context. Applying fixes is an explicit new prompt to the selected source session, never automatic editing by the reviewer. | regression + integration |
| Worktree fleet | Fleet runs never execute in the primary working tree. Cleanup rejects dirty or unmerged worktrees unless force is explicit, and verification output is bounded and secret-redacted. | regression + integration |
| Storage hygiene | Storage audit is read-only and never follows symlinks. Cleanup defaults to dry run and may delete only dead numeric-PID lock files and aged regular non-symlink logs; databases, memory, versions, summaries, and credentials are outside the deletion set. | regression + integration |
| Desktop runtime diagnostics | Process, skills, log, and session-database diagnostics are read-only local-only surfaces. Secret exposure scans are explicit, aggregate counts/session IDs only, cache by database/WAL file signatures, and never return raw credential strings; broken-skill cleanup defaults to dry run and may unlink only symlinks re-verified as dangling. | regression + integration |
| Memory vault | Memory vault reads are constrained to validated `.md` filenames directly inside `memory/` or `parent_summaries/`; traversal and symlink reads fail closed. | regression + integration |
| Boost remote boundary | Remote devices may read PED/review/fleet status within scope, but raw worktree patches, capsule mission writes, diagnostics, hygiene, memory, PED administration, worktree mutation, and verification-command routes fail closed. | regression + integration |
| Dead locals | Unused TypeScript locals, parameters, imports, and private types are compile errors rather than review-only cleanup. | compiler gate |
| Service ownership | `service install/restart` must not report success while an orphaned devinpp daemon owns the fixed daemon port; orphaned devinpp owners are stopped, foreign owners fail loudly, and the launchd-managed owner is left for `kickstart -k`. | integration regression |

## Open or unproven rules

- ACP cache TTL is inferred from observed prompt-cache behavior, not vendor documentation.
- Official per-session billing counters can remain zero even when aggregate quota percentage increases.
- Desktop notification DOM parsing depends on text formats that Devin may change.
- Aggregate quota velocity is observational evidence, not invoice-grade accounting.
