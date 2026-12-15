# parseCurationPlan

`parseCurationPlan(text, view, ranges) → folds[]`. Extracts the JSON plan from a model reply and
resolves block numbers against the same table the prompt numbered. A fold whose blocks contain a real
user message is refused; the model is told to split the fold around that block. A fold covering the
workspace instructions in force ([`instructionAuthority`](instructionAuthority.md)) is refused too,
and the listing marks that block `instructions` so the delegate can avoid it without seeing the
validator. The same goes for a reminder block: the listing marks it `reminder`, and a range naming one as an
endpoint is refused (inside the span it is legal). The judgement itself is `foldRangeProblem`/`spanProblem` in `lib/blocks.js`,
the one the file validator and the tool's `apply` also use; this parser only words the refusal in the
block numbers its listing printed.

---

[Delegated curation](../learn/delegated-curation.md) · [Reference](index.md)
