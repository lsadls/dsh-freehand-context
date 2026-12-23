# parseCurationPlan

`parseCurationPlan(text, view) → folds[]`. Extracts the JSON plan from a model reply and
resolves block numbers against `blocks(view)`, the one table the prompt numbered, its bounds and span
indices included. A fold whose blocks contain a real
user message is refused; the model is told to split the fold around that block. A fold covering the
workspace instructions in force ([`instructionAuthority`](instructionAuthority.md)) is refused too,
and the listing marks that block `instructions` so the delegate can avoid it without seeing the
validator. A block marked `survey` is a re-injected survey line the plugin retires by itself, so
the delegate is told to leave it out of every range.
The judgement is `intakeFolds(..., voice: 'plan')` in `lib/foldIntake.js`, which normalizes the
endpoints, runs `foldRangeProblem` from `lib/blocks.js` (delegating to `spanProblem`) and refuses an
empty summary or an overlap — the same judgement the tool's `apply` runs in its own voice, with the
refusal worded in the block numbers this listing printed.

---

[Delegated curation](../learn/delegated-curation.md)
