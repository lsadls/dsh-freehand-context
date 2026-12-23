# `fhcxt` tool

Registered by the plugin; the model calls it in place of shelling out to edit the mirror. Its
description names the survey line head `Call fhcxt apply at next step` as the request, because that
line is the only thing pointing at it in a profile that ships no prompt, and states one line per
action. The `apply` line says the `hint:folds` array is the argument and that it goes out in the
same step with no draft and no second `survey`: the hint is already the plan, and a thinking pass
between reading the table and sending the call only lets the table go stale.
Only the tool itself carries a `description` in the schema; parameter entries carry types (and
`action`'s enum) without repeating those rules. The `survey` line also names the two numbers on the table's size line: `request=` the last request
size (`context=` the estimate before any usage) and `aim=` the size a fold should reach. It is the
only model-visible place those fields are explained.

| Parameter  | Type                                  | Effect                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `action`   | `"survey"` \| `"apply"` \| `"recall"` | `survey` prints the block table and size summary; `apply` commits `folds`; `recall` reads folded originals by seq range from the session log, by the originals' own seqs rather than a replacement note's seq. Any other value is refused.                                                                                                                                                                                                                                                                                                                                                                         |
| `folds`    | array of `[from, to, summary]`        | Every entry is `[fromBlock, toBlock, summary]`: block numbers inclusive and integer, `from <= to`, no overlap between runs, and no user message covered; a survey block is retired by the plugin whether or not the document keeps it, so `hint:folds=` never names one. The `hint:folds=[[from,to,""],...]` array (from `survey`'s last line) is this argument verbatim: every `""` is your summary, sent at once — no draft, no second `survey`. `summary` must be non-empty and states the conclusions only — no `Next:` line, no narration of what happened — and the whole curation goes in one `apply` call. |
| `range`    | array of `[fromSeq, toSeq]`           | `recall`: inclusive seq ranges, always a list of pairs; the seqs are the folded originals' own seqs, not the replacement note's seq. Items come back in the given order and a seq already returned is not repeated; each item is headed `## seq N [role] (fold F)`. Seqs in a range that are in no fold or carry no model message are skipped and named on a final `skipped:` line grouped by reason with consecutive runs compressed (`skipped: not in any fold: 1-4, 7`); nothing recalled is a refusal that repeats this hint. `range` is required.                                                             |
| `maxChars` | integer                               | `recall`: output cap in characters; `0` is uncapped and overrides `recallMaxChars`. Output past the cap is cut with an explicit truncation marker.                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

`apply` takes the whole curation in one call — the tool description states this, so the survey line does
not repeat it. The fold ranges come from the `hint:folds=` line `survey` prints: `tailHint` already
splits at every user message and trims empty blocks, so each entry it prints is a legal run. The rest
is unchanged: the runs are validated against one table and committed together. A bad entry does not
refuse the batch: its run is skipped and named on a trailing `skipped: fold #a-#b (<reason>)` line,
while the legal runs commit. That covers a wrong shape, non-integer or backwards endpoints, a range
outside the table, an empty summary, a fold over a user message or the instructions in force, a
broken call/result pair, and two overlapping runs — the first entry keeps its span and the later one
is skipped by name. A batch with nothing legal left is refused as a whole, naming every reason and the
table's size. A committed fold renumbers every block below it, so a second `apply` for the same step would
resolve its numbers against a table its own first call shortened — and fold whatever moved up while
the reply still said `applied:`. That second call is refused until a `survey` (or any call that prints
the table) has been read; the refusal is only `run fhcxt survey before retrying` — the model re-reads
the table instead of being told how the old numbers shifted.

The tool's description names the argument boundary: `from`/`to` are block numbers from the table, not
seqs, and a pasted JSON array that quotes them (`"5"`) is normalized to the same block rather than
skipped. Every `""` in the hint is a placeholder for a non-empty, conclusions-only summary; leaving
one blank still skips that fold, and a summary that narrates the fold instead of stating its result
writes a useless note.
`folds` sent as a JSON-encoded string is parsed into its array; a non-array or invalid string is
refused whole with the table size instead of being iterated character by character.

Only the summary a fold writes is committed wrapped in `<summary>…</summary>`. A summary is a
`user`-role item, so the tag is what marks it as plugin-written in a transcript that otherwise shows
the user's own words and the folded past as one run of user messages; text that already carries the
tag is not wrapped twice. An in-place rewrite, an added item and a retirement's own line (a skill's
name) are not summaries and stay plain; a retirement that leaves no text writes an empty line.

A committed `apply` answers with `context edit applied: N changes, <before> -> <after> context tokens.`
The reply is the only place the model reads that outcome: `before` is the provider count of the request
carrying the pre-edit surface and `after` scales that anchor by the calibrated surface ratio
([`surfaceTokens`](surfaceTokens.md)): `before × surfaceTokens(post) / surfaceTokens(pre)`. The edited
surface has not been sent yet, and the token meter's heuristic would leave ~19k phantom tokens after a
large CJK fold. No survey line repeats the change count or the pair.
On a committed `apply` the reply ends with `Continue user's last request: <last user utterance>`: every folded
answer now sits in the transcript as a user-role note, so the newest line no longer marks the question
in flight; naming the last real user message keeps the model from answering an older one. A refusal
carries no such line.

`recall` takes `range: [[fromSeq, toSeq], ...]` and returns the originals inside those spans, each headed with the fold it belongs to; a seq already returned is not repeated, and unmatched seqs are listed on a trailing `skipped:` line grouped by reason, consecutive runs compressed to `a-b`. The seqs are the folded originals' own seqs, not the replacement note's seq: a note's seq is itself a replacement event and is reported as `not in any fold`. It reads the log only: the original texts are never deleted, so undo costs a read, not a re-run, and needs no files on disk.

There is no prune parameter and no automatic prune: tool results outside the folds stay as they are. Compression is the fold summary, which is the edit `recall` can reverse; shortening a result the model chose to keep would be a second edit path with no undo.

Refusals start with `context edit not applied:` and name the fix; refusals that depend on the table
also state its size, so the retry needs no second survey.

---

[The `fhcxt` tool](../learn/the-fhcxt-tool.md)
