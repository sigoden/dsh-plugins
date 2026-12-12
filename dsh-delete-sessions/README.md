# dsh-delete-sessions

Delete sessions from the DSH sidebar, replacing the built-in Archive actions:

| Menu | Removed | Added |
| --- | --- | --- |
| Workspace context menu | Archive all sessions | **Delete all sessions** |
| Session context menu | Archive session | **Delete session** |

Deletion is permanent: the session's saved history is removed, it disappears from the sidebar and from the `@` reference menu, and it cannot be undone. "Delete session" also removes the session's nested subagent sessions; side conversations, rewinds, and ordinary forks are kept.

The plugin also keeps the `@` menu clean of untitled blank sessions. Blank sessions are only hidden, never deleted automatically.

**Delete session** uses the shipped Rename shortcut's prefix: `Ctrl+Alt+D` on Windows and Linux, `Cmd+Alt+D` on macOS, on Desktop and Web alike. Linux Web leaves it unbound, exactly as the shipped Rename command does, and it can be rebound or cleared in Settings → Shortcuts. The shortcut targets the session shown in the main view and opens the confirmation dialog, which is on by default; with no session open it does nothing.

## Install

```
dsh plugin --profile web add dsh-delete-sessions
```

## Configuration

| Field | Default | Meaning |
| --- | --- | --- |
| `confirmDelete` | `true` | Show a confirmation dialog before deleting. |

The field is editable in the Web GUI under **Plugins → dsh-delete-sessions**: the package's page shows a switch, and **Save** writes the value into the profile's `cordis.patch.yml`. **Reset** next to an overridden field clears the stored value so the default applies again. The same value can also be set directly in the profile patch:

```yaml
- id: delete-sessions
  name: dsh-delete-sessions
  config:
    confirmDelete: true
```

A saved `confirmDelete` change applies to the next deletion without a restart.

## Notes

- Deleting a session that the app has open stops its running work first. Restart the app to free it completely; until then it can still be listed under "All conversations (show archived)" and restored.
- A reference already typed or pasted from an older draft still resolves, even after that session is deleted.
- Archived sessions are not offered in the `@` menu either; unarchiving brings them back.
- Attachments (images and files) are not deleted with the session.
- Search may still show a deleted session briefly until its index refreshes.
