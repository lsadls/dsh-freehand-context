# Quick start

Shortest path from an installed package to a conversation whose context the model can edit.

## 1. Install

```bash
cd ~/.dsh/profiles/web            # the profile that will mount it
npm install dsh-freehand-context  # or: npm install link:/path/to/this/checkout
```

The bundle's `cordis.patch.yml` inserts the plugin entry at the profile's root, so the install is the
mount:

```yaml
- insert:
    - id: freehand-context
      name: dsh-freehand-context
      config:
        curateAtContext: 128000
        curateAimRatio: 0.125
```

It brings no preset and no persona: the profile keeps its prompt and its tools, and this package adds
the context file, the survey message, the `fhcxt` tool and one short system-prompt section stating
how the model treats `<summary>` notes and a committed `apply`.

## 2. Change the configuration

Patch the entry by id from the profile's own layer. `config` is replaced as a whole key, so restate
every field you keep — a line carrying only `curateAimRatio` drops `curateAtContext` back to its default of `128000` and
the survey line never fires:

```yaml
- id: freehand-context
  config:
    curateAtContext: 96000
    curateAimRatio: 0.2
```

To run it inside one preset instead of every agent, `disabled: true` the inserted entry and `insert:`
your own under that preset's `plugins`. Every field is optional; see
[Configuration](../reference/config.md) for the full list.

## 3. Check it runs

Start the profile and send one message. The mirror appears under the harness's home directory:

```bash
ls ~/.dsh/fhcxt/<sessionId>/context.json
```

Once the surface crosses `curateAtContext`, a step carries a user-role survey line instead:

```text
Call fhcxt apply at next step | over budget
```

No file means the entry is not mounted: the patch failed silently, so check the **stderr** of
`dsh --profile web --dump-config` (the exit code stays 0 either way).

## 4. Turn it off

Remove the entry, or set `survey: false` to keep the file and drop the survey lines. Nothing already in the
conversation changes: the mirror and the survey lines are ordinary surface items.
