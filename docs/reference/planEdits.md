# planEdits

`planEdits(view, document, knownSeqs, options, workspace) → { items, status }`. Parses an edited
mirror document into an item list, refusing as a whole: unknown or repeated `seq`, a backwards or
pair-splitting span, an emptied user message, an added item that is not `user`, and in-place
reordering.

`knownSeqs` is the id set of the mirror the model read. A `{seq}` entry that merely keeps an item
outside that set is a no-op and is accepted — the id cannot be dropped anyway, so refusing it would
cost the whole edit for nothing. Rewriting such an item's text, or naming it as a `replaces`
endpoint, is still refused: the model never read it, and the refusal points at `fhcxt survey` for
the ids as the surface has them now.

---

[Edits are resolved by position, not by arithmetic](../learn/edits-are-resolved-by-position-not-by-arithmetic.md) · [Reference](index.md)
