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
