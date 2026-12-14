# planEdits

`planEdits({ view, document, knownSeqs }) → plan | { reject }`. Parses an edited mirror
document into a plan, refusing as a whole: unknown or repeated `seq`, a backwards or pair-splitting
span, a span covering a user message, rewriting a user message in place, an added item that is not
`user`, and in-place reordering. A user message omitted from the document is kept automatically
rather than dropped into a fold, and an assistant reply named for an in-place rewrite is skipped.

`view` is the current surface, `document` the parsed file, and `knownSeqs` the id set of the mirror
the model read.

A successful plan is `{ edits, ranges, adds }`: no notes, because an applied edit's status carries the
outcome alone and every refusal states its own reason. A range may carry `auto: true`, which marks a
retired instruction snapshot rather than a fold the model asked for; `commitPlan` writes it with
`source.kind: 'freehand-collapse'` instead of `'freehand-prune'`.

Superseded workspace instructions are retired here rather than by a prompt rule: every
`agent-instructions` item except the one [`instructionAuthority`](instructionAuthority.md) names is
folded into a range of its own, whether or not the model kept it, because the host re-sends the whole
document and an old copy can never be needed again. Nothing is retired until the snapshot in force is
inside `knownSeqs` — before that, the old copy is the instructions the model is working under. A span or
an in-place rewrite covering the snapshot in force is refused.

A `{seq}` entry that merely keeps an item outside `knownSeqs` is a no-op and is accepted — the id
cannot be dropped anyway, so refusing it would cost the whole edit for nothing. Rewriting such an
item's text, or naming it as a `replaces` endpoint, is still refused: the model never read it, and the
refusal points at `fhcxt survey` for the ids as the surface has them now.

---

[Edits are resolved by position, not by arithmetic](../learn/edits-are-resolved-by-position-not-by-arithmetic.md) · [Reference](index.md)
