# dsh-plugins

A personal collection of [DSH](https://github.com/deepseek-ai/deepseek-harness) (DeepSeek Harness) bundles. Each top-level directory is a standalone, installable DSH plugin package.

## Plugins

| Bundle | What it does | Config |
| --- | --- | --- |
| [`dsh-delete-sessions`](./dsh-delete-sessions) | Replaces the sidebar Archive actions with permanent session deletion: **Delete all sessions** on a Workspace and **Delete session** on a row, plus an optional confirmation dialog. Also hides blank sessions from `@` and prunes stale blanks at startup. | `confirmDelete` (default `false`), `pruneBlankSessions` (default `true`), `blankSessionMaxAgeHours` (default `24`) |
| [`dsh-global-memory`](./dsh-global-memory) | Injects a global-memory block into the system prompt of every agent in the profile, with an editable textarea on the plugin's page. | `memory` (empty by default) |
| [`dsh-oneshot`](./dsh-oneshot) | Registers the **Oneshot Mode** agent preset: every model request carries the system prompt and the current turn only, while the full conversation stays in the session log. | `retainUserMessages` (default `0`; the preset ships `1`) |

Each bundle's own `README.md` documents its behavior and configuration in detail.
