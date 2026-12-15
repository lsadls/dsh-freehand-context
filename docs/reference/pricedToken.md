# pricedToken

`pricedToken(item, survey) → number`. One item's price: the harness's per-node figure from
`survey.nodes` when that seq was measured, else `itemTokens`.

Nodes are projection-priced (images and files carry their routed cost) and the unmeasured rest is a
heuristic, so the per-message figure is the harness's split of the request, not a second estimate.
`survey`, the survey line and the file mirror all price through this function.

---

[The survey line](../learn/the-survey-line.md)
