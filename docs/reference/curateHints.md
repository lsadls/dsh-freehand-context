# curateHints

`curateHints(items) → { counted, tokens, toolTokens }`. Foldable-surface accounting: items that are
neither survey lines nor already-folded spans, their total, and the tool-role share of it. `toolTokens`
sets the `toolTokensBaseline` the growth trigger is measured against; `counted` gates the survey line so a
surface with nothing to fold stays silent. `tokens` has no reader since the survey line stopped printing the
foldable size — the `survey` table is the only place that number appears.

---

[The survey line](../learn/the-survey-line.md)
