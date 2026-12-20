# renderSurvey

`renderSurvey({ session, state, options = DEFAULTS, preview = 24 }) → string`. The block table plus the
size summary, each fact once: `blocks=` and `tok=` (no `items=`: the block count is the numbering basis,
and an item count beside it read as a second block count), the survey count (`surveys=`) with its size,
token totals by role with plugin notes counted as `summary` rather than `user` (the role split has no
`instructions` bucket, so the in-force snapshot counts as `summary` here while its block line is marked
`instructions`), one size line — `request=`
(the provider's figure, `state.surface.lastStepInput`) when the surface measured one, else `context=`
(`state.survey.tokens`, the same figure plus a chars/3.6 guess) — carrying `aim=` (the target the verdict
implies) when the step computed one, and the `fixed=system … + tools …` split when
`state.survey.breakdown` is set. Then one line per block —
`#n firstSeq-lastSeq tok preview` — with ` survey`, ` summary` (a plugin note, the only item of its block),
` user` (a real utterance, which a fold must go around), ` instructions` (the workspace instructions in
force, neither folded nor rewritten) or ` empty` as its marker. A plugin note folds like any other
block, which is why it is `summary` and not `user`. The preview strips a fold summary's outer
`<summary>`/`</summary>` wrapper; a user utterance's text is shown untouched.

The survey line names the trigger alone, so `request=`/`aim=` (or `context=`/`aim=` before any usage) is where a curating step reads the two
numbers. The last line is the `hint:` field `tailHint` renders (`hint:folds=[[a,b,""],...]`,
omitted when nothing is foldable) — the `folds` argument `apply` takes, so it is pasted with only the
placeholder summaries replaced. It is on hand whenever the survey is read, including a compression the
user asked for, which arrives with no survey line. The table is contiguous above it.

`preview` is the only variable cost of the table and it was ~80% of the output: a 52-block surface
printed 50 characters per block, 3311 of its 3551 characters. Identity sits at the head of a block and
the line already carries the role and the size, so the default is 24. There is no ranking line
(`big:`) and no `user:`/`summary:` listing: both re-printed sizes, seqs and block numbers the table
already carries, and the mark on the block line says the same thing once.

Every item is priced through `withPrices(..., state.survey)`, so `tok=`, the role split and the block
sizes use `state.survey.nodes` (the harness's per-seq prices) instead of `itemTokens` when the session
has been measured. `state.surface.lastStepInput` supplies `request=`. A committed edit consumes the
pre-edit assistant usage through `scanUsage()` and zeroes `lastStepInput`, so `request=` never prints
the pre-edit request size beside the folded surface.

`aim=` comes from `state.survey.verdict.aim`, derived from `state.survey.tokens`, so on a `request=`
line it is the target for that estimate, not a ratio of the printed provider figure.

---

[Blocks](../learn/blocks.md)
