# curationPrompt

`curationPrompt(view, options, ranges) → string`. The auxiliary prompt for delegated curation: a
terse block listing (number, role, size, preview, call/result pairing) plus the fold rules. The keep
rule is explicit: every user message stays verbatim and in order, so a user block never enters a fold
range.

---

[Delegated curation](../learn/delegated-curation.md) · [Reference](index.md)
