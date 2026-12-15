# renderSurvey

`renderSurvey({ session, state, options = DEFAULTS, preview = 24 }) → string`. The block table plus the
size summary, each fact once: `items=`, `blocks=`, `tok=`, the reminder count with its size and
token totals by role, `request=` when the surface measured one, `context=` (the size the trigger fired at) with `aim=` (the target it implies) whenever `state.reminder.tokens` is set and the step computed a verdict, and
the `fixed=system … + tools …` split when `state.reminder.breakdown` is set. Then one line per block —
`#n firstSeq-lastSeq tok preview` — with ` reminder`, ` note` (a plugin note, the only item of its block),
` user` (a real utterance, which a fold must go around), ` instructions` (the workspace instructions in
force, neither folded nor rewritten) or ` empty` as its marker. A plugin note folds like any other
block, which is why it is `note` and not `user`.

The reminder line names the trigger alone, so `context=`/`aim=` is where a curating step reads the two
numbers. The last line is the `hint:` field `tailHint` renders (`hint:folds=[[a,b,"<summary>"],...]`,
omitted when nothing is foldable) — the `folds` argument `apply` takes, so it is pasted with only the
placeholder summaries replaced. It is on hand whenever the survey is read, including a compression the
user asked for, which arrives with no reminder line. The table is contiguous above it.

`preview` is the only variable cost of the table and it was ~80% of the output: a 52-block surface
printed 50 characters per block, 3311 of its 3551 characters. Identity sits at the head of a block and
the line already carries the role and the size, so the default is 24. There is no ranking line
(`big:`) and no `user:`/`note:` listing: both re-printed sizes, seqs and block numbers the table
already carries, and the mark on the block line says the same thing once.

Every item is priced through `withPrices(..., state.reminder)`, so `tok=`, the role split and the block
sizes use `state.reminder.nodes` (the harness's per-seq prices) instead of `itemTokens` when the session
has been measured. `state.surface.lastStepInput` supplies `request=`.

---

[Blocks](../learn/blocks.md) · [Reference](index.md)
