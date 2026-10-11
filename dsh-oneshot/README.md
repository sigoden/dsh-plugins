# dsh-oneshot

A DSH bundle that registers a **Oneshot Mode** agent preset: every model request carries the system prompt and the current turn only, while the full conversation stays in the session log.

## Install

```
dsh plugin --profile <profile> add dsh-oneshot
```

Then start the agent with the **Oneshot Mode** preset (`oneshot`). The preset is the shipped `standard` tool set plus this plugin.

## Behavior

The plugin collapses the request surface, not the transcript:

- A `agent/pre-step` handler marks the agent whenever a step claims queued messages.
- On that step's `agent/request`, it appends one empty `developer/message` whose `replace` surface op covers every surface node from the cut point to the newest one.
- An empty developer message projects to no wire message, so the collapsed region never reaches the provider. The request becomes: system prompt + retained messages + the current turn.
- The current user message is appended after the collapse, so it is always sent.

Only steps that claim new messages are affected. Tool-call steps later in the same turn keep their own tool results.

Because the operation is purely a surface change, the session log is untouched: replay, resume, session tooling, and the Web UI still show the whole conversation.

## Config

```yaml
- id: oneshot
  name: 'dsh-oneshot'
  config:
    retainUserMessages: 1
```

`retainUserMessages` (default `0`) — how many of the earliest human-originated user messages to keep before collapsing. Only messages whose `source.kind` is `user` are counted; injected context and reminders are ignored. The shipped preset sets `1`, so each request carries the system prompt, the original task from the first user message, and the current turn. With `0`, each request carries the system prompt and the current turn only.

## Caveat

The preset duplicates the shipped `standard` plugin list verbatim in `cordis.patch.yml`, with this bundle's row appended. When a DSH upgrade changes `standard`, this preset keeps the old list until that row is re-synced.
