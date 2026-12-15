# surfaceTokens

`surfaceTokens(items) → number`. Calibrated size of a surface in provider tokens:
`0.28 × ASCII + 1 × non-ASCII`, over every item's `text` and its tool-call names and arguments.

The harness heuristic ([`approxTokens`](approxTokens.md), four ASCII chars per token) undercounts
English by about 30%. A `fhcxt apply` reply uses this model as a ratio on the provider anchor —
`after = before × surfaceTokens(post) / surfaceTokens(pre)` — so the fixed system/tools cost stays in
the anchor and cancels out. It is never a price of its own: survey sizes and thresholds remain the
harness's numbers.

---

[`approxTokens`](approxTokens.md) · [The `fhcxt` tool](../learn/the-fhcxt-tool.md)
