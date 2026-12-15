# curationPrompt

`curationPrompt(view, options, ranges) → string`. The auxiliary prompt for delegated curation: a
terse block listing (number, role, size, preview, call/result pairing) plus the fold rules. The keep
rule is explicit: every user message stays verbatim and in order, so a user block never enters a fold
range, and a block marked `instructions` is the workspace instructions in force, which is refused the
same way; a block marked `reminder` is a re-injected reminder line, refused as an endpoint too (inside a
same way; a block marked `reminder` is a re-injected reminder line that folds like any other block. The rules are stated in full in the prompt itself — the auxiliary model never sees this
package's docs or the main model's tool schema — and an existing summary is named as editable
history, so a plan may fold it into a newer summary instead of carrying it forever. The summary it asks for states the conclusions only — no `Next:` line and no narration of what happened.

---

[Delegated curation](../learn/delegated-curation.md) · [Reference](index.md)
