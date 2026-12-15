# Blocks

Curation reasons in **blocks**, not items: an assistant tool call plus every result answering it is
one block, because a span may not separate them. Reminder lines are blocks too, but the plugin
retires them itself: `planEdits` drops every reminder the model has already read, whether or not the
document kept it, because the line is re-injected every step and an old copy can never be needed
again. `tailHint` therefore trims a reminder block from a run's endpoints — an entry spent on one
buys a summary of a line that is already gone — and a reminder sitting between two foldable blocks
stays inside the span and is swallowed for free. A plugin note is a block
as well and folds like any other: the table marks it ` note`, never ` user`, because `user` marks the
user utterances a fold has to go around, and a note is editable history. `fhcxt` numbers blocks in
table order; the delegated prompt and the survey table use the same numbers, so a plan that reads
correctly folds the intended span.

`lib/blocks.js` owns the block: `blocks(view)` derives one object per block (`number`, `items`, `seqs`,
`tokens`, and the `reminder` / `empty` / `user` / `authority` marks) so the survey, the delegated
listing, the hint and the legality check read the same facts instead of re-deriving them from a slice.
`foldRangeProblem` is the one legality judgement a fold range crosses — endpoints in table order, no
user message, no instruction snapshot in
force, no separated tool call — and
`spanProblem` is the same judgement over an arbitrary span of items. The file validator, the delegated
parser and the tool's `apply` each render their own refusal wording from that verdict, so a new
protected kind is added in one module and cannot differ by entry point. `tailHint` splits its runs on
that same per-block judgement, so a span the hint prints is one `apply` accepts: a block that is
illegal on its own — an assistant message whose tool call has no result in the surface yet, the step
in flight — breaks a run like a user message does. The renumbering guard a committed fold leaves
behind lives here too (`recordFoldedTable`, `clearFoldedTable`, `foldedTableRefusal`): a fold replaces
a run of blocks with one note, so the numbers a second call carries point at blocks that moved up, and
any committed edit clears the guard because the table it described is gone.

---

[All concepts](index.md) · [Reference](../reference/index.md)
