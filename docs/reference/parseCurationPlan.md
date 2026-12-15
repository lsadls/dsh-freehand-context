# parseCurationPlan

`parseCurationPlan(text, view) → folds[]`. Extracts the JSON plan from a model reply and
resolves block numbers against `blocks(view)`, the one table the prompt numbered, its bounds and span
indices included. A fold whose blocks contain a real
user message is refused; the model is told to split the fold around that block. A fold covering the
workspace instructions in force ([`instructionAuthority`](instructionAuthority.md)) is refused too,
and the listing marks that block `instructions` so the delegate can avoid it without seeing the
validator. A block marked `reminder` is a re-injected reminder line the plugin retires by itself, so
the delegate is told to leave it out of every range.
The judgement itself is `foldRangeProblem` in `lib/blocks.js` (which delegates to `spanProblem`), the
one the file validator and the tool's `apply` also use; this parser only words the refusal in the
block numbers its listing printed.

---

[Delegated curation](../learn/delegated-curation.md) · [Reference](index.md)
