# contextBreakdown

`contextBreakdown(session, projections) → {systemTokens, toolsTokens, messageTokens} | null`. The
harness's split of the request into system prompt, tool definitions and messages.

`getProjections` wraps each projection in `{asOfSeq, values, meta}`, so the split is read from
`values.contextBreakdown`; a bare `contextBreakdown` read returns `undefined` on every step and
silently leaves `state.survey.breakdown` at `null`. The survey table no longer prints a `fixed=`
line (see [`renderSurvey`](renderSurvey.md)). Any non-finite count, a
missing projection service or a throwing read returns `null`.

---

[The survey line](../learn/the-survey-line.md)
