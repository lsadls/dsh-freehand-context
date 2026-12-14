# Blocks

Curation reasons in **blocks**, not items: an assistant tool call plus every result answering it is
one block, because a span may not separate them. Meter lines are blocks too, but never fold
candidates — they are re-injected every step, so folding one saves nothing. `fhcxt` numbers blocks in
table order; the delegated prompt and the survey table use the same numbers, so a plan that reads
correctly folds the intended span.

---

[All concepts](index.md) · [Reference](../reference/index.md)
