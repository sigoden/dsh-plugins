# dsh-delete-sessions

Delete sessions from the DSH sidebar, replacing the built-in Archive actions:

| Menu | Removed | Added |
| --- | --- | --- |
| Workspace context menu | Archive all sessions | **Delete all sessions** |
| Session context menu | Archive session | **Delete session** |

Deletion is permanent. The plugin removes the session's stored JSONL log directory and its projection-cache record, drops its pin/archive membership, and tells open pages to drop the row. "Delete session" also removes the session's recursively nested subagent sessions; side conversations, rewinds, and ordinary forks are kept.

**Delete session** uses the shipped Rename shortcut's prefix: `Ctrl+Alt+D` on Windows and Linux, `Cmd+Alt+D` on macOS, on Desktop and Web alike. Linux Web leaves it unbound, exactly as the shipped Rename command does, and it can be rebound or cleared in Settings → Shortcuts. The shortcut targets the session shown in the main view and opens the confirmation dialog when `confirmDelete` is enabled; with no session open it does nothing.

## Install

```
dsh plugin --profile web add dsh-delete-sessions
```

## Configuration

| Field | Default | Meaning |
| --- | --- | --- |
| `confirmDelete` | `false` | Show a confirmation dialog before deleting. |

The row ships with `confirmDelete: false`, so a menu click deletes immediately. To ask for confirmation, set the field in the profile's `cordis.patch.yml`:

```yaml
- id: delete-sessions
  name: dsh-delete-sessions
  config:
    confirmDelete: true
```

The field is `.volatile()`, so a saved change reaches open pages without a restart and applies to the next deletion.

## How deletion works

1. The browser calls `POST /api/delete-sessions.session` or `POST /api/delete-sessions.workspace`.
2. For each target, the Host:
   - stops running work (a live session is stopped and archived, which also hides it and blocks further model steps);
   - removes the id from the registry's pin and archive sets;
   - resolves the stored artifact through `ctx.sessionPersistence.stat()` and unlinks only `session*.jsonl`, `session*.jsonl.zstd`, and `session.lock`, then removes the empty session directory;
   - deletes the session's projection-cache record through the `storageDomain` `session_projcache` table, when the profile composes that store, so a cold read cannot serve a checkpoint folded from a deleted log;
   - emits `api-session/removed` so open pages drop the row.
3. A per-session failure does not block the remaining sessions; the response reports `deleted` and `failed` lists, and the UI shows a notice.

The projection record is deleted as a keyed record, never as a file: the store is written behind the reader and its on-disk layout is a backend detail.

On start the plugin also sweeps projection-cache records whose session no longer exists in persistence. A session deleted while it is still loaded into the Host is checkpointed once more when it detaches, so this sweep is what makes the next start clean; it also collects records left by earlier releases.

The binding appears in Settings → Shortcuts as **Delete session** and can be rebound or cleared there; the Session row menu shows the effective binding next to the item.

## How Archive is replaced

DSH `0.3.0` registers the Archive entries inside `ui-workspace` and offers no public API to withdraw or rename another plugin's menu contribution (duplicate contribution ids fail, and Slot priority cannot replace data actions). The browser half therefore overrides the Client `remoteAccess.source` answer for `workspace/archiveSession` and `workspace/archiveAllSessions`, which hides those entries and the hover Archive button, then registers Delete entries at the same menu positions. Every other access answer is delegated unchanged. The override is an undocumented Client-service usage: unloading the plugin restores the previous answers, but a DSH upgrade should be checked before relying on it.

## Known limitations

- A session already loaded into the Host process cannot be unloaded by the plugin. It is stopped and archived so it disappears immediately, but it is fully gone only after the Host restarts; until then it can still appear under "All conversations (show archived)" and be unarchived.
- The archive-set entry for a deleted live session stays behind as an inert id.
- Only per-session artifact backends are supported. With the SQLite session-persistence backend, deletion reports that the mounted storage does not expose a per-session artifact.
- Attachments (images and files) are not deleted with the session.
- A session deleted while it is still loaded into the Host may be checkpointed again at detach, so its projection-cache record can reappear until the next Host start sweeps it.
- The `Archive session` keyboard shortcut still archives; unbind it in Settings if it should not remain.
- The SQLite full-text index reconciles on the next search, so a deleted session can briefly appear in search results.

## Development

```text
node --check index.js client.js lib/delete.js
node --test tests/delete.test.mjs
```
