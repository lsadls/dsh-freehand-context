# Blocks

Curation reasons in **blocks**, not items: an assistant tool call plus every result answering it is
one block, because a span may not separate them. Reminder lines are blocks too, but never fold
candidates — they are re-injected every step, so folding one saves nothing. A plugin note is a block
as well and folds like any other: the table marks it ` note`, never ` user`, because `user` marks the
user utterances a fold has to go around, and a note is editable history. `fhcxt` numbers blocks in
table order; the delegated prompt and the survey table use the same numbers, so a plan that reads
correctly folds the intended span.

---

[All concepts](index.md) · [Reference](../reference/index.md)
