# `fhcxt` tool

Registered by the plugin; the model calls it in place of shelling out to edit the mirror. Its
description opens by saying it is what the notice is asking for, because that notice is the only
thing pointing at it in a profile that ships no prompt.

| Parameter  | Type                                  | Effect                                                                                                                                                              |
| ---------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `action`   | `"survey"` \| `"apply"` \| `"recall"` | `survey` prints the block table and size summary; `apply` commits `folds`; `recall` reads the originals of a fold from the session log. Any other value is refused. |
| `folds`    | array of `{from, to, summary}`        | Block numbers, both inclusive and integer, `from <= to`, no overlap between runs. A meter block cannot be an endpoint. `summary` must be non-empty.                 |
| `fold`     | integer                               | `recall`: a fold's event seq, as the listing prints it. Answers with every original item of that fold, each headed `## seq N [role]`.                               |
| `seq`      | integer                               | `recall`: one original item's full text. The seq must be in some fold's `sourceEventSeqs`, otherwise the call is refused with the fold listing.                     |
| `maxChars` | integer                               | `recall`: output cap in characters; `0` is uncapped and overrides `recallMaxChars`. Output past the cap is cut with an explicit truncation marker.                  |

`recall` with no arguments lists every fold in the session log newest first (`fold N: seqs A-B (n items, X tok)`), where `N` is the replacement event's seq. It reads the log only: the original texts are never deleted, so undo costs a read, not a re-run, and needs no files on disk.

Every commit shortens tool results outside the folded runs to `[pruned]` above `200` tokens (`PRUNE_AT`): a kept result is the bulk left over after its run is gone, and an opt-in flag meant the model had to notice it and spend a call.

Refusals start with `context edit not applied:` and name the fix; refusals that depend on the table
also state its size, so the retry needs no second survey.

---

[The `fhcxt` tool](../learn/the-fhcxt-tool.md) · [Reference](index.md)
