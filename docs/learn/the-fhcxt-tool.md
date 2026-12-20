# The `fhcxt` tool

The same edits, available to the model inside the step: `action="survey"` prints the block table — the
size line (`request=`/`context=` with `aim=`), one line per block, and the `hint:` fold spans — all of
it also arrives with the survey line, so a firing
step needs no `survey` call of its own — and `action="apply"` commits `folds` in one write. The hint
array is pasted as the argument and sent in the same step, with no draft and no second `survey`: the
hint is the plan already, so a deliberation pass only lets the table go stale. A bad
entry is skipped and named on a trailing `skipped:` line while the legal runs commit; only a batch
with nothing legal left is refused, naming every reason and the table's current size. Overlapping
runs keep the first entry. A fold is not incremental: it
replaces a run of blocks with one note, so every block below it moves up and the numbers a second call
would carry belong to a table that no longer exists. The survey line asks for one `apply` call carrying
every fold, and an `apply` that follows a committed fold without a fresh `survey` is refused rather
than resolved against the moved blocks; the refusal is one line, `run fhcxt survey before retrying`,
because re-reading the table is the whole fix. Nothing prunes tool results the model
chose to keep: the fold summary is the compression, and it is the edit `recall` can undo. A table injected by the
step clears that guard before it is shown: the numbers it carries are current, so its first `apply` is never
refused as stale. `action="recall"` reads the originals of folds back from the session log:
`range: [[fromSeq, toSeq], ...]` returns every folded original inside those inclusive spans, in the
given order and without repeats, each headed with its fold; pass the originals' own seqs, not the
replacement note's seq, which is itself a replacement event and is reported as `not in any fold`; seqs that are in no fold or carry no model
message are listed on a trailing `skipped:` line grouped by reason with consecutive runs compressed,
so a fold is reversible without re-running anything
and without maintaining a second copy. Output past `recallMaxChars` is cut with a marker that says to
narrow the range or pass `maxChars: 0`.

A delivered table arms a gate: until an `apply` lands, every tool call but `fhcxt` is refused, and the
refusal is a one-line hint naming the one call that would work (see
[`toolGate`](../reference/toolGate.md)). The table is the one input a fold needs, so a step
spent on anything else pays another cache break for a table that goes stale meanwhile.
The description's `survey` line says what the size line's numbers are — `request=` the last request
size (`context=` the estimate before any usage), `aim=` the size a fold should reach — because
nowhere else the model reads explains them (see [`fhcxt-tool`](../reference/fhcxt-tool.md)).
The step hook keeps the delivered line on the surface while the gate is armed and injects no fresh
table, so a failed `apply` can still read its block numbers without the surface stacking two
block-number tables; a new turn releases the obligation.

A committed `apply` answers with `context edit applied: N changes, <before> -> <after> context tokens.`:
the reply is the only place the model reads the outcome, so no survey line repeats it. `before` is the
provider's count for the request that carried the pre-edit surface; the edited surface has not been sent
yet, so `after` is that anchor scaled by the calibrated surface ratio — `before ×
surfaceTokens(post) / surfaceTokens(pre)`, see [`surfaceTokens`](../reference/surfaceTokens.md). The
token meter's chars/4 heuristic undercounts ASCII and answered 27,801 where the next request reported
8,695 after a large CJK fold.
On a committed `apply` the reply ends with `Continue user's last request: <last user utterance>`: the fold
leaves the transcript as a run of `user`-role items (the user's words and the plugin's notes), so the
newest line no longer marks the question in flight. The last real user message named there is the one
to answer; a refusal carries no such line. Each fold summary is wrapped in `<summary>…</summary>` by
`commitPlan`, which is what tells a plugin-written summary from a user utterance inside that run; an
in-place rewrite, an added item or a retirement's own line stays plain.

That distinction is also stated in the system prompt: the plugin registers its own section (see
[`systemPromptSection`](../reference/systemPromptSection.md)) saying that the model manages the
context, that `<summary>` content is plugin-written summary rather than user input, to call `fhcxt`
when it is injected automatically or the user asks to compress, and to continue the user's task
after `apply` instead of stopping. The section is an ordinary `ctx.systemPrompt.section()`, so a
persona with `complete: true` still owns the whole prompt and suppresses it; `complete: false`
keeps it alongside the profile's own prompt.
