# reminderText

`reminderText({ state, options, reuse = false }) → string | null`. Renders the reminder line for this step, or
`null` when there is nothing to say. A firing step opens with `use fhcxt to compress now`, then the
trigger and its target, then the fold shape from `tailHint`. The tool's own schema carries the arguments — including the one-apply batching rule — so the reminder line names none of them, and everything the `survey` action prints (sizes, block ranking, per-role
split) is left out rather than duplicated on every curating step. Before rendering, `state.surface.view`
is priced with `withPrices(..., state.reminder)`, so `tailHint` works on the harness's per-seq prices.

`reuse` is the second rendering of the same step, after a delegated fold: it does not advance
`state.reminder.steps`, and it re-judges the new size only when the delegated plan was applied. The
probe's verdict is otherwise reused, so a second rendering cannot re-arm the repeat-step timer.

`state.status.fresh` makes the line carry `state.status.line()`. Refusal statuses (`context edit not
applied:`, `curate delegation rejected the plan:`) are printed only when they differ from
`state.status.refusal`, which the line sets and `write()` clears through `status.reset()`: resending
the same bad edit is silent, while a different refusal, a refusal after a real edit, and every applied
status still print.

---

[The reminder line](../learn/the-reminder-line.md) · [Reference](index.md)
