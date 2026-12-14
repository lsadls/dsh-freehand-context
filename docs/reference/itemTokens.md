# itemTokens

`itemTokens(item) → number`. Estimated request tokens of one surface item: its text plus the name and
arguments of every tool call it carries.

`textOf` keeps text blocks only, so a `bash` call's command line lives in `toolCalls.arguments` and is
absent from `item.text`. Sizing by text alone read the surface ~1.4x smaller than the provider's own
count, which put the biggest command lines outside `big:` and made `aim` look unreachable. When the
session has been measured, `survey`, the meter line and the file mirror price each item by the
harness's per-node figure instead (`ctx.tokenMeter.measure().nodes`); projection nodes (images,
files) carry their routed cost, text nodes may be a heuristic, and this estimate is only the fallback.

---

[The notice line](../learn/the-meter-line.md) · [Reference](index.md)
