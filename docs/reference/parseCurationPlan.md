# parseCurationPlan

`parseCurationPlan(text, view, ranges) → folds[]`. Extracts the JSON plan from a model reply and
resolves block numbers against the same table the prompt numbered. A fold whose blocks contain a real
user message is refused; the model is told to split the fold around that block. A fold covering the
workspace instructions in force ([`instructionAuthority`](instructionAuthority.md)) is refused too,
and the listing marks that block `instructions` so the delegate can avoid it without seeing the
validator.

---

[Delegated curation](../learn/delegated-curation.md) · [Reference](index.md)
