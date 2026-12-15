# `fhcxt` tool

Registered by the plugin; the model calls it in place of shelling out to edit the mirror. Its
description opens by saying context compression is the model's own responsibility and that the tool is
what the survey line is asking for, because that line is the only thing pointing at it in a profile that
ships no prompt.

| Parameter  | Type                                  | Effect                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `action`   | `"survey"` \| `"apply"` \| `"recall"` | `survey` prints the block table and size summary; `apply` commits `folds`; `recall` reads the originals of a fold from the session log. Any other value is refused.                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `folds`    | array of `[from, to, summary]`        | Every entry is `[fromBlock, toBlock, summary]`: block numbers inclusive and integer, `from <= to`, no overlap between runs, and no user message covered; a survey block is retired by the plugin whether or not the document keeps it, so `hint:folds=` never names one. The `hint:folds=[[from,to,"<summary>"],...]` array (from `survey`'s last line) is this argument: paste it, replace every placeholder summary with the conclusions, and send it. `summary` must be non-empty and states the conclusions only — no `Next:` line, no narration of what happened — and the whole curation goes in one `apply` call. |
| `fold`     | integer                               | `recall`: a fold's event seq, as the listing prints it. Answers with every original item of that fold, each headed `## seq N [role]`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `seq`      | integer                               | `recall`: one original item's full text. The seq must be in some fold's `sourceEventSeqs`, otherwise the call is refused with the fold listing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `maxChars` | integer                               | `recall`: output cap in characters; `0` is uncapped and overrides `recallMaxChars`. Output past the cap is cut with an explicit truncation marker.                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

`apply` takes the whole curation in one call — the `folds` schema states this, so the survey line does
not repeat it. The fold ranges come from the `hint:folds=` line `survey` prints: `tailHint` already
splits at every user message and trims empty blocks, so each entry it prints is a legal run. The rest
is unchanged: the runs are validated against one table and committed together. A user message is
kept verbatim and in order, so a fold covering one is refused and the fix is to split the span around
it. Every problem in the batch is named in one refusal, so a retry does not spend a round trip per
problem. A committed fold renumbers every block below it, so a second `apply` for the same step would
resolve its numbers against a table its own first call shortened — and fold whatever moved up while
the reply still said `applied:`. That second call is refused until a `survey` (or any call that prints
the table) has been read; the refusal is only `run fhcxt survey before retrying` — the model re-reads
the table instead of being told how the old numbers shifted.

A committed `apply` answers with `context edit applied: N changes, <before> -> <after> context tokens.`
The reply is the only place the model reads that outcome: `before` is the provider count of the request
carrying the pre-edit surface and `after` scales that anchor by the calibrated surface ratio
([`surfaceTokens`](surfaceTokens.md)): `before × surfaceTokens(post) / surfaceTokens(pre)`. The edited
surface has not been sent yet, and the token meter's heuristic would leave ~19k phantom tokens after a
large CJK fold. No survey line repeats the change count or the pair.

`recall` with no arguments lists every fold in the session log newest first (`fold N: seqs A-B (n items, X tok)`), where `N` is the replacement event's seq. It reads the log only: the original texts are never deleted, so undo costs a read, not a re-run, and needs no files on disk.

There is no prune parameter and no automatic prune: tool results outside the folds stay as they are. Compression is the fold summary, which is the edit `recall` can reverse; shortening a result the model chose to keep would be a second edit path with no undo.

Refusals start with `context edit not applied:` and name the fix; refusals that depend on the table
also state its size, so the retry needs no second survey.

---

[The `fhcxt` tool](../learn/the-fhcxt-tool.md)
