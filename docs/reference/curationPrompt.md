# curationPrompt

`curationPrompt(view, options, extra?) → string`. The auxiliary prompt for delegated curation: a
terse block listing (number, role, size, preview, call/result pairing) plus the fold rules. The keep
rule is explicit: every user message stays verbatim and in order, so a user block never enters a fold
range, and a block marked `instructions` is the workspace instructions in force, which is refused the
same way; a block marked `survey` is a re-injected survey line the plugin retires by itself, so
it stays out of every range.
The listing numbers blocks from `blocks(view)`, the same table `parseCurationPlan` resolves the reply
against, so no second numbering exists to disagree with it.
The rules are stated in full in the prompt itself — the auxiliary model never sees this
package's docs or the main model's tool schema — and a block marked `summary` (the note a previous fold
or a retired snapshot left) is named as already compressed: never folded on its own, kept inside a
range only when the range covers the blocks around it. The summary it asks for states the conclusions only — no `Next:` line and no narration of what happened.

---

`extra.fullText: true` (used by the `/fhcxt` command) replaces each 120-character preview line with
the block header plus every covered item's full text and `[tool call name id]` argument lines, with no
`maxItemChars` clipping; the intro sentence says full text follows. `extra.targetTokens` adds an
overall size-target paragraph asking for aggressive contiguous folds that leave about that many tokens.

---

[Delegated curation](../learn/delegated-curation.md)
