# pricedToken

`pricedToken(item, reminder) → number`. One item's price: the harness's per-node figure from
`reminder.nodes` when that seq was measured, else `itemTokens`.

Nodes are projection-priced (images and files carry their routed cost) and the unmeasured rest is a
heuristic, so the per-message figure is the harness's split of the request, not a second estimate.
`survey`, the reminder line and the file mirror all price through this function.

---

[The reminder line](../learn/the-reminder-line.md) · [Reference](index.md)
