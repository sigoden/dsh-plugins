# dsh-plugins

A personal collection of [DSH](https://github.com/deepseek-ai/deepseek-harness) (DeepSeek Harness) bundles. Each top-level directory is a standalone, installable DSH plugin package.

## Plugins

| Bundle | What it does | Config |
| --- | --- | --- |
| [`dsh-global-memory`](./dsh-global-memory) | Injects a global-memory block read from `$DSH_HOME/MEMORY.md` into the system prompt of every agent in the profile. | none |
| [`dsh-oneshot`](./dsh-oneshot) | Registers the **Oneshot Mode** agent preset: every model request carries the system prompt and the current turn only, while the full conversation stays in the session log. | `retainUserMessages` (default `0`; the preset ships `1`) |

Each bundle's own `README.md` documents its behavior and configuration in detail.
