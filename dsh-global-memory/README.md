# dsh-global-memory

A DSH bundle that appends one global-memory block to the system prompt of every agent in the profile.

## Install

```
dsh plugin --profile <profile> add dsh-global-memory
```

## Behavior

On every prompt assembly it reads `$DSH_HOME/MEMORY.md` and contributes one section to the System Prompt:

```
<<global-memory>>
# Content from $DSH_HOME/MEMORY.md 
<</global-memory>>
```

## Missing or empty memory

A file that is absent, empty, whitespace-only, a directory, or unreadable contributes nothing: the section text is empty, and an empty section is dropped at render. Any other read failure is reported through the plugin logger.
