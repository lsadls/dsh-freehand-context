# curateReason

`curateReason(contextTokens, baselineTokens, curate, naggedAt, naggedStep, step) → string[]`. Which
triggers fire (`over budget: N`, `growth only: +N`) and the aim they imply. The thresholds
(`curateAtContext`, `curateSinceEdit`) decide the verdict but are not printed: the model acts on the
size, not on the line it is being compared to.

---

[The notice line](../learn/the-meter-line.md) · [Reference](index.md)
