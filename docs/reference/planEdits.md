# planEdits

`planEdits({ view, document, knownSeqs, workspace }) → plan | { reject }`. Parses an edited mirror
document into a plan, refusing as a whole: unknown or repeated `seq`, a backwards or pair-splitting
span, a span covering a user message, rewriting a user message in place, an added item that is not
`user`, and in-place reordering. A user message omitted from the document is kept automatically with
a note rather than dropped into a fold.

`view` is the current surface, `document` the parsed file, and `knownSeqs` the id set of the mirror
the model read. `workspace` is the base for the advisory body-path existence check and is required:
the caller passes the session workspace, so no call silently validates against `process.cwd()`.

A successful plan is `{ edits, ranges, adds, notes }`. `notes` carries advisory summary problems
(a missing `next:`, a command not in the span, a body path neither in the span nor on disk) that the
caller reports on an applied fold rather than turning into a refusal.

A `{seq}` entry that merely keeps an item outside `knownSeqs` is a no-op and is accepted — the id
cannot be dropped anyway, so refusing it would cost the whole edit for nothing. Rewriting such an
item's text, or naming it as a `replaces` endpoint, is still refused: the model never read it, and the
refusal points at `fhcxt survey` for the ids as the surface has them now.

---

[Edits are resolved by position, not by arithmetic](../learn/edits-are-resolved-by-position-not-by-arithmetic.md) · [Reference](index.md)
