# dsh-global-memory

A DSH bundle that appends one global-memory block to the system prompt of every agent in the profile.

## Install

```
dsh plugin --profile <profile> add dsh-global-memory
```

## Behavior

On every prompt assembly the row contributes one section to the System Prompt, built from its own `memory` config field:

```
<<global-memory>>
# your memory prose
<</global-memory>>
```

The field is declared volatile, so editing it updates the running row without restarting DSH.

## Editing the memory

Open **Plugins → dsh-global-memory** in the Web GUI. The package's page shows an editable textarea; **Save** writes the value into the profile's `cordis.patch.yml`:

```yaml
- id: global-memory
  name: dsh-global-memory
  config:
    memory: |
      - Prefer Chinese for explanations.
      - Code and comments in English.
```

`Reset` clears the override, which falls back to the schema default (empty).

## Missing or empty memory

An empty or whitespace-only value contributes nothing: the section text is empty, and an empty section is dropped at render.
