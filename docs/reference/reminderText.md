# reminderText

`reminderText({ state, options, reuse = false }) → string | null`. Renders the reminder line for this step, or
`null` when there is nothing to say. The message is wrapped in `<fhcxt-reminder>` / `</fhcxt-reminder>`
on their own lines, because it is injected as a `user` turn and nothing else on the surface marks it as
the plugin's. A firing step opens with `use fhcxt to compress now` and then names the trigger
(`over budget`, `growth only: +N`). The size, the aim and the `hint:` spans are not
part of the line: `survey` prints `context=`/`aim=` and ends with the spans, so everything the `survey`
action prints is left out rather than duplicated on every curating step. The tool's own schema carries
the arguments — including the one-apply batching rule — so the reminder line names none of them. Before
rendering, `state.surface.view` is priced with `withPrices(..., state.reminder)`, which is what
`curateHints` measures the growth baseline from.

`reminderText` returns the trigger and the status only; the pre-step hook (`lib/step.js`) appends the
[`renderSurvey`](renderSurvey.md) table to it, inside the same tag and after those lines, so the step
that fires carries the block map it needs. A `null` return still means the step appends nothing.

`reuse` is the second rendering of the same step, after a delegated fold: it does not advance
`state.reminder.steps`, and it re-judges the new size only when the delegated plan was applied. The
probe's verdict is otherwise reused, so a second rendering cannot re-arm the repeat-step timer.

`state.status.fresh` makes the line carry `state.status.line()`. Refusal statuses (`context edit not
applied:`, `curate delegation rejected the plan:`) are printed only when they differ from
`state.status.refusal`, which the line sets and `write()` clears through `status.reset()`: resending
the same bad edit is silent, while a different refusal and a refusal after a real edit still print.
A tool `apply` carries its change count and `before -> after` pair in the reply, so
`status.resolveEdit` publishes no status line for it; a file edit's pair and a delegated fold's
outcome still print.

---

[The reminder line](../learn/the-reminder-line.md) · [Reference](index.md)
