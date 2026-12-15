# surveyText

`surveyText({ state, options, reuse = false }) → string | null`. Renders the survey line for this step, or
`null` when there is nothing to say. The message is injected as a `user`-role message with no wrapper
tag: host-side readers identify it by `source.kind === "fhcxt-survey"`, and the text head
`Call fhcxt apply at next step` identifies it on the surface (`SURVEY_LINE` still accepts the legacy
head `use fhcxt to compress now` and a legacy leading tag on lines already on older surfaces). A firing step opens with `Call fhcxt apply at next step` and then names the trigger
(`over budget`, `growth only: +N`). The size, the aim and the `hint:` spans are not
part of the line: `survey` prints `request=` (or `context=` before any usage) and `aim=` and ends with the spans, so everything the `survey`
action prints is left out rather than duplicated on every curating step. The tool's own schema carries
the arguments — including the one-apply batching rule — so the survey line names none of them. Before
rendering, `state.surface.view` is priced with `withPrices(..., state.survey)`, which is what
`curateHints` measures the growth baseline from.

`surveyText` returns the trigger and the status only; the pre-step hook (`lib/step.js`) appends the
[`renderSurvey`](renderSurvey.md) table to it, after those lines, so the step
that fires carries the block map it needs. A `null` return still means the step appends nothing.

`reuse` is the second rendering of the same step, after a delegated fold: it does not advance
`state.survey.steps`, and it re-judges the new size only when the delegated plan was applied. The
probe's verdict is otherwise reused, so a second rendering cannot re-arm the repeat-step timer.

`state.status.fresh` makes the line carry `state.status.line()`. Refusal statuses (`context edit not
applied:`, `curate delegation rejected the plan:`) are printed only when they differ from
`state.status.refusal`, which the line sets and `write()` clears through `status.reset()`: resending
the same bad edit is silent, while a different refusal and a refusal after a real edit still print.
A tool `apply` carries its change count and `before -> after` pair in the reply, so
`status.resolveEdit` publishes no status line for it; a file edit's pair and a delegated fold's
outcome still print.

---

[The survey line](../learn/the-survey-line.md)
