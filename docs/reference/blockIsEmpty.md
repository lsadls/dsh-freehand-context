# blockIsEmpty

`blockIsEmpty(items) → boolean`. True when no item of one block carries text after trimming: the block
the `survey` table marks `empty`. Such a block is the step in flight (an assistant message with
reasoning and a tool call but no text), or a retired snapshot that left nothing behind, so a fold over
it can only produce a placeholder summary.

[`tailHint`](tailHint.md) trims an empty block from a run's endpoints and keeps one that sits between
two foldable blocks, the same rule it applies to a reminder block. [`renderSurvey`](renderSurvey.md)
uses the same predicate for its `empty` mark, so the hint and the table agree by construction.

---

[Folding](../learn/folding.md) · [Reference](index.md)
