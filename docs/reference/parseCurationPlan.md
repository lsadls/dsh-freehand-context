# parseCurationPlan

`parseCurationPlan(text, view, ranges) → folds[]`. Extracts the JSON plan from a model reply and
resolves block numbers against the same table the prompt numbered. A fold whose blocks contain a real
user message is refused; the model is told to split the fold around that block.

---

[Delegated curation](../learn/delegated-curation.md) · [Reference](index.md)
