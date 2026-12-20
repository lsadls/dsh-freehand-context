# renderSurvey

`renderSurvey({ session, state, options = DEFAULTS, preview = 24 }) → string`. The block table: one
size line, one line per block, and the `hint:` field — each fact once.

One size line — `request=`
(the provider's figure, `state.surface.lastStepInput`) when the surface measured one, else `context=`
(`state.survey.tokens`, the same figure plus a chars/3.6 guess) — carrying `aim=` (the target the verdict
implies) when the step computed one. The tool description's `survey` line is the only model-visible
place those two numbers are named. Then one line per block —
`#n firstSeq-lastSeq preview` — with ` survey`, ` summary` (a plugin note, the only item of its block),
` user` (a real utterance, which a fold must go around), ` instructions` (the workspace instructions in
force, neither folded nor rewritten) or ` empty` as its marker. A plugin note folds like any other
block, which is why it is `summary` and not `user`. The preview strips a fold summary's outer
`<summary>`/`</summary>` wrapper; a user utterance's text is shown untouched.

The last line is the `hint:` field `tailHint` renders (`hint:folds=[[a,b,""],...]`, omitted when
nothing is foldable) — the `folds` argument `apply` takes, so it is pasted with only the placeholder
summaries replaced. It is on hand whenever the survey is read, including a compression the user asked
for, which arrives with no survey line. The table is contiguous above it.

Only what a fold decision reads is printed: no block count (`blocks=`, `items=`) — the last block
number is the count; no total (`tok=`), no survey count (`surveys=`), no per-role token split and no
`fixed=system … + tools …` split; no per-block size either — the block's preview is what a fold is
chosen from, and `hint:` already names every legal run. The block lines and the `hint:` array are what a fold is chosen
from, so those totals rode on every survey without changing a decision, and `fixed=` prices the part
no edit can reach. A ranking line (`big:`) and `user:`/`summary:` listings were dropped earlier for
the same reason: they re-printed sizes, seqs and block numbers the table already carries.

`preview` is the only variable cost of the table and it was ~80% of the output: a 52-block surface
printed 50 characters per block, 3311 of its 3551 characters. Identity sits at the head of a block and
the line already carries the role, so the default is 24.

`withPrices(..., state.survey)` is what the survey line's measurement prices its view with, so the
growth baseline reads `state.survey.nodes` (the harness's per-seq prices) instead of `itemTokens` when
the session has been measured; the block lines print no size of their own.
`state.surface.lastStepInput` supplies `request=`. A committed edit consumes the pre-edit
assistant usage through `scanUsage()` and zeroes `lastStepInput`, so `request=` never prints the
pre-edit request size beside the folded surface.

`aim=` comes from `state.survey.verdict.aim`, derived from `state.survey.tokens`, so on a `request=`
line it is the target for that estimate, not a ratio of the printed provider figure.

---

[Blocks](../learn/blocks.md)
