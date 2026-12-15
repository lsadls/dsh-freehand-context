# The `fhcxt` tool

The same edits, available to the model inside the step: `action="survey"` prints the block table, its size summary,
the size, the aim and the `hint:` fold spans — all of it also arrives with the survey line, so a firing
step needs no `survey` call of its own — and `action="apply"` commits `folds` in one write. Refusals name what to fix and the
table's current size, so a retry does not need another survey. A fold is not incremental: it
replaces a run of blocks with one note, so every block below it moves up and the numbers a second call
would carry belong to a table that no longer exists. The survey line asks for one `apply` call carrying
every fold, and an `apply` that follows a committed fold without a fresh `survey` is refused rather
than resolved against the moved blocks, and the refusal names the shift each folded span caused
(`#a-#b moved up by b-a`) so a retry does not have to re-read the table for it. Nothing prunes tool results the model
chose to keep: the fold summary is the compression, and it is the edit `recall` can undo. A table injected by the
step clears that guard before it is shown: the numbers it carries are current, so its first `apply` is never
refused as `the previous apply renumbered this table`. `action="recall"` reads the originals of a fold back from the session log: no
arguments list the folds newest first, `{fold}` returns a fold's items, and ``{seq}`returns one item's
text, so a fold is reversible without re-running anything and without maintaining a second copy. Output
past`recallMaxChars`is cut with a marker that names both arguments:`{seq}`for one item,`{fold}`
for a whole fold.

A delivered table arms a gate: until an `apply` lands, every tool call but `fhcxt` is refused, and the
refusal is the hint — the table's size, the call that was refused, and the one call that would
work (see [`toolGate`](../reference/toolGate.md)). The table is the one input a fold needs, so a step
spent on anything else pays another cache break for a table that goes stale meanwhile.

A committed `apply` answers with `context edit applied: N changes, <before> -> <after> context tokens.`:
the reply is the only place the model reads the outcome, so no survey line repeats it. `before` is the
provider's count for the request that carried the pre-edit surface; the edited surface has not been sent
yet, so `after` is that anchor scaled by the calibrated surface ratio — `before ×
surfaceTokens(post) / surfaceTokens(pre)`, see [`surfaceTokens`](../reference/surfaceTokens.md). The
token meter's chars/4 heuristic undercounts ASCII and answered 27,801 where the next request reported
8,695 after a large CJK fold.
