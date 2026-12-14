# `fhcxt` tool

Registered by the plugin; the model calls it in place of shelling out to edit the mirror. Its
description opens by saying context compression is the model's own responsibility and that the tool is
what the reminder line is asking for, because that line is the only thing pointing at it in a profile that
ships no prompt.

| Parameter  | Type                                  | Effect                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ---------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `action`   | `"survey"` \| `"apply"` \| `"recall"` | `survey` prints the block table and size summary; `apply` commits `folds`; `recall` reads the originals of a fold from the session log. Any other value is refused.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `folds`    | array of `[from, to, summary]`        | Each entry is a three-element array: block numbers, both inclusive and integer, `from <= to`, no overlap between runs. Neither a reminder block nor a user message can be covered. The `hint:` spans (from the reminder line or from `survey`'s last line) are the ranges: one entry per span, in the listed order, each starting at the `#a` it names, so no boundary is derived from the table. `summary` must be non-empty, and its schema description states the writing method: `Next:` then the conclusion, written once straight into the field, with no draft or re-read in thinking (nothing checks the shape). Send every fold in one `apply` call. |
| `fold`     | integer                               | `recall`: a fold's event seq, as the listing prints it. Answers with every original item of that fold, each headed `## seq N [role]`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `seq`      | integer                               | `recall`: one original item's full text. The seq must be in some fold's `sourceEventSeqs`, otherwise the call is refused with the fold listing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `maxChars` | integer                               | `recall`: output cap in characters; `0` is uncapped and overrides `recallMaxChars`. Output past the cap is cut with an explicit truncation marker.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

`apply` takes the whole curation in one call — the `folds` schema states this, so the reminder line does
not repeat it. The fold ranges come from the `hint:` field the reminder line and `survey` both print: `tailHint` already splits at every
user message and trims reminder blocks, so each span it prints is a legal run and the model only names
where the span starts. Where the last span reaches into the step in progress, the entry ends at that
step's first block. The rest is unchanged: the runs are validated against one table and committed together. A user message is
kept verbatim and in order, so a fold covering one is refused and the fix is to split the span around
it. A committed fold renumbers every block below it, so a second `apply` for the same step would
resolve its numbers against a table its own first call shortened — and fold whatever moved up while
the reply still said `applied:`. That second call is refused until a `survey` (or any call that prints
the table) has been read; the refusal carries the table's current size.

`recall` with no arguments lists every fold in the session log newest first (`fold N: seqs A-B (n items, X tok)`), where `N` is the replacement event's seq. It reads the log only: the original texts are never deleted, so undo costs a read, not a re-run, and needs no files on disk.

There is no prune parameter and no automatic prune: tool results outside the folds stay as they are. Compression is the fold summary, which is the edit `recall` can reverse; shortening a result the model chose to keep would be a second edit path with no undo.

Refusals start with `context edit not applied:` and name the fix; refusals that depend on the table
also state its size, so the retry needs no second survey.

---

[The `fhcxt` tool](../learn/the-fhcxt-tool.md) · [Reference](index.md)
