# Blocks

Curation reasons in **blocks**, not items: an assistant tool call plus every result answering it is
one block, because a span may not separate them. Reminder lines are blocks too, but never fold
candidates — they are re-injected every step, so folding one saves nothing. A plugin note is a block
as well and folds like any other: the table marks it ` note`, never ` user`, because `user` marks the
user utterances a fold has to go around, and a note is editable history. `fhcxt` numbers blocks in
table order; the delegated prompt and the survey table use the same numbers, so a plan that reads
correctly folds the intended span.

`lib/blocks.js` owns the block: `blocks(view)` derives one object per block (`number`, `items`, `seqs`,
`tokens`, and the `reminder` / `empty` / `user` / `authority` marks) so the survey, the delegated
listing, the hint and the legality check read the same facts instead of re-deriving them from a slice.
`foldRangeProblem` is the one legality judgement a fold range crosses — endpoints in table order, no
reminder line as an endpoint (inside the span it is legal), no user message, no instruction snapshot in
force, no separated tool call — and
`spanProblem` is the same judgement over an arbitrary span of items. The file validator, the delegated
parser and the tool's `apply` each render their own refusal wording from that verdict, so a new
protected kind is added in one module and cannot differ by entry point. The renumbering guard a
committed fold leaves behind lives here too (`recordFoldedTable`, `clearFoldedTable`,
`foldedTableRefusal`): a fold replaces a run of blocks with one note, so the numbers a second call
carries point at blocks that moved up.

---

[All concepts](index.md) · [Reference](../reference/index.md)
