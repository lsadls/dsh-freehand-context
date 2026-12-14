# curateReason

`curateReason({ contextTokens, baselineTokens, curate, naggedAt = null, naggedStep = null, step = null }) → { reasons, atHit, aim }`.
Which triggers fire (`over budget: N`, `growth only: +N`) and the aim they imply. `curate` carries
`{ contextTokens, sinceEdit, repeatSteps, aimRatio }`, where `0` disables a trigger. The thresholds
decide the verdict but are not printed: the model acts on the size, not on the line it is being
compared to. `atHit` says whether the absolute threshold fired, and `aim` is the target size (`null`
when no trigger fired).

---

[The reminder line](../learn/the-reminder-line.md) · [Reference](index.md)
