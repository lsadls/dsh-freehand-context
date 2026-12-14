# renderSurvey

`renderSurvey({ session, state, options = DEFAULTS, preview = 50, top = 10 }) → string`. The block
table plus the size summary: `items=`, `blocks=`, token totals by role, meter count (`not foldable`),
request estimate, the `fixed=system … + tools …` split when `state.meter.breakdown` is set, `big:`,
then one line per block (`#n firstSeq-lastSeq tok preview`) with ` meter`, ` note` (a plugin note, the
only item of its block) and ` empty` marking the special shapes.

`user:` lists the items `isUserUtterance` accepts — the R1 set a fold must go around — and `note:`
lists the plugin's own user-role history, which folds like any other block. One merged line made a
fold note read as a message that may not be touched.

Every item is priced through `withPrices(..., state.meter)`, so `tok=`, the role split, `big:` and the
block sizes use `state.meter.nodes` (the harness's per-seq prices) instead of `itemTokens` when the
session has been measured. `state.surface.lastStepInput` supplies `request=`.

---

[Blocks](../learn/blocks.md) · [Reference](index.md)
