# renderSurvey

`renderSurvey({ session, state, options = DEFAULTS, preview = 50, top = 10 }) → string`. The block
table plus the size summary: `items=`, `blocks=`, token totals by role, meter count, request estimate,
the `fixed=system … + tools …` split when `state.meter.breakdown` is set, `big:` and `user:` lines,
then one line per block (`#n firstSeq-lastSeq tok preview`, ` meter` marked).

Every item is priced through `withPrices(..., state.meter)`, so `tok=`, the role split, `big:` and the
block sizes use `state.meter.nodes` (the harness's per-seq prices) instead of `itemTokens` when the
session has been measured. `state.surface.lastStepInput` supplies `request=`.

---

[Blocks](../learn/blocks.md) · [Reference](index.md)
