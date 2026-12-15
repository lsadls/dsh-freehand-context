# The surface and its mirror

The **surface** is the message list the harness will send on the next call. This package mirrors it
into a file, one entry per surface item, each carrying the item's durable `seq`:

```text
~/.dsh/fhcxt/<sessionId>/context.json
```

The default lives under the harness's home directory rather than in the workspace, so no repository
needs a `.gitignore` entry and `git clean` cannot remove it; set `file` to a workspace-relative path
to keep the mirror with the project.

The mirror is the model's own memory: editing an entry's `text` changes what that item says on the
next call, and a `{"replaces": [startSeq, endSeq], "text": "…"}` entry swaps a run of items for one
message. The file is a convenience, never the source of truth — the surface is, and the file is
rebuilt from it after every edit.

The document holds one key, `items`. The prose header the plugin used to write (`file`, `how_to_edit`,
8 paragraphs ≈ 480 tokens), the pending `status` line and the provider `usage` block are gone: no reader
took any of them back (`planEdits` reads `document.items` alone), and `status` and `usage` repeated what
the survey line and its `request=` already print. A model that opens the file pays for the entries, not
for a manual. The edit contract is carried by the refusals instead — each names the rule it enforced —
and by this page.
