# Devin++ extension API

Devin++ has two extension surfaces. The API is deliberately narrow because Devin sessions can consume real quota.

## 1. Middleware modules

User middleware lives in `~/.config/devinpp/middleware/*.js` or `*.mjs` and is loaded by the local daemon. A module exports an object:

```js
export default {
  description: 'what this middleware does',
  ui() {
    return {
      statusItems: [{ id: 'mine', text: 'mine', title: 'shown in Desktop HUD and web console' }],
      panels: [{ id: 'mine-panel', title: 'Mine', lines: ['plain text only'] }],
      pages: [{ id: 'mine-page', title: 'Mine', lines: ['plain text only'] }],
      sessionActions: [{ id: 'mine-action', label: 'Open', action: { type: 'open' } }],
    };
  },
  async onPrompt(input, context) {
    // return { text } to rewrite, { block: reason } to stop, or nothing
  },
  async onAction(action, context) {
    // return { block: reason } to stop destructive/costly actions
  },
  onEvent(event, context) {},
  onResponse(response, context) {},
  async onTick(context) {
    // controlled background hook, called by the daemon about every 30s
  },
};
```

Current API version: `1` (`context.apiVersion`).

### Lifecycle

- Middleware is loaded when the daemon starts.
- `GET /api/middleware` also reloads modules; web console Settings effectively refreshes when opened.
- Explicit hot reload: `POST /api/middleware` with `{"reload":true}`.
- Modules are imported with a cache-busting query, so a reload picks up file edits.
- Load errors do not crash the daemon; they appear in `/api/middleware` and Settings.
- Enabled state is persisted in `~/.config/devinpp/config.json` under `middlewareEnabled`.

### UI contributions

- Middleware `ui` contributions are read-only, text-only contributions.
- They are merged dynamically into `/api/ui-registry` with IDs prefixed as `mw:<middleware>:<item>`.
- They are not persisted into `ui-registry.json`; persistent registrations belong to `window.devinPlus` clients.
- UI must be plain data. HTML, scripts, styles and arbitrary DOM injection are intentionally unsupported.
- Status items also appear in the Desktop HUD when the injector is live.
- Session actions are declarative only. Supported action types are `open`, `watch`, `unwatch`, `priority`, and `queue`; `queue` requires an explicit user click and still goes through probe/cost guard before dispatch.

### Safety and permissions

There is no sandbox yet. Treat middleware as trusted local code. Do not install middleware you would not run as a shell script. The API is intentionally narrow:

- Middleware can observe events and responses.
- Middleware can run controlled `onTick` background hooks inside the daemon. Ticks run per module with a timeout, failures are isolated and exposed in `/api/middleware`/Settings, and a still-running module is skipped rather than re-entered; arbitrary unmanaged processes are still outside the API.
- Middleware can rewrite or block daemon-issued prompts before they are sent.
- Middleware can block guarded actions such as session deletion.
- Middleware cannot access Devin renderer internals directly.
- Middleware cannot inject arbitrary HTML into Devin Desktop.
- Middleware cannot silently bypass cost policy; blocking is safer than rewriting.

Never store secrets in middleware files. If a middleware needs a secret, read it at runtime from a user-owned config location and never log it.

## 2. `window.devinPlus` in the web console

The web console exposes a persistent UI registry:

```js
await devinPlus.registerStatusItem({ id: 'demo', text: 'demo', title: 'safe status text' });
await devinPlus.registerPanel({ id: 'demo-panel', title: 'Demo', lines: ['plain text'] });
await devinPlus.registerPage({ id: 'demo-page', title: 'Demo', lines: ['plain text'] });
await devinPlus.registerSessionAction({ id: 'demo-open', label: 'Open', action: { type: 'open' } });
await devinPlus.unregisterPanel('demo-panel');
```

Registered items are persisted in `~/.config/devinpp/ui-registry.json`; DOM nodes are transient and rebuilt from the registry.

## Example

Copy the example into the user middleware directory:

```sh
mkdir -p ~/.config/devinpp/middleware
cp examples/middleware/session-signal.js ~/.config/devinpp/middleware/
curl -X POST http://127.0.0.1:3426/api/middleware -d '{"reload":true}'
```

Then open Settings or `/api/middleware`. Remove the file and reload again to disable it.

## Not currently part of the API

These are deliberate non-goals until there is a safe Devin-native API:

- arbitrary renderer DOM injection from middleware
- silent turn steering inside an active generation
- turn rewind or fork-from-turn-N
- unmanaged background processes outside the daemon-controlled `onTick` lifecycle
- marketplace installation of unreviewed remote code
