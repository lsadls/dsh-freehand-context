# meterText

`meterText(state, turn, step, options, reuse) → string | null`. Renders the notice for this step, or
`null` when there is nothing to say. A firing step is the tool name (`Use fhcxt`) plus the trigger and
its target, then the fold shape from `tailHint`. The tool's own schema carries the arguments, so the
notice names none of them, and everything the `survey` action prints (sizes, block ranking, per-role
split) is left out rather than duplicated on every curating step. Before rendering, `state.view` is
priced with `withPrices`, so `tailHint` works on the harness's per-seq prices.

`state.statusFresh` adds the `fhcxt status:` line. Refusal statuses (`context edit not applied:`,
`curate delegation rejected the plan:`) are printed only when they differ from `state.lastRefusal`,
which the line sets and `write()` clears: resending the same bad edit is silent, while a different
refusal, a refusal after a real edit, and every applied status still print.

---

[The notice line](../learn/the-meter-line.md) · [Reference](index.md)
