# tailHint

`tailHint(view, table?) → string`. `hint:folds=[[a,b,"<summary>"],...]`, one entry per run when real user
messages split the surface: each run names its first block through its last foldable block, and the
array is the `folds` argument `apply` takes, so a caller replaces the placeholder summaries and sends
it without deriving a boundary. Context is a summary chain,
so a block no fold swallowed stays in the request every step; a suffix that merely reaches the reminder's
`aim` keeps the oldest blocks and buys one more reminder line. Each run therefore starts at its first
foldable block.

The tool description names these spans as the fold ranges, so the model sends each run as one entry
and derives no boundary from the table. `survey` prints the field as its last line and is the only
surface that does: the reminder line names the trigger alone.

A real user message is kept verbatim and in order, so it is not part of any run and no span crosses
it. The workspace instructions in force ([`instructionAuthority`](instructionAuthority.md)) split the
runs the same way: a span crossing that block would be refused, so a hint that named it would cost the
round trip it exists to save. The cache cost is deliberately not printed: the model acts on the span, and a token figure beside
it is one more number to reconcile with the survey. Reminder blocks are trimmed from the endpoints,
because `planEdits` retires them itself: a fold entry spent on one buys a summary of a line the
plugin is dropping anyway. Between two foldable blocks a reminder stays inside the span. An empty
block — one whose items carry no text, the `empty` mark [`survey`](renderSurvey.md) prints — is
trimmed the same way: it is the step in flight (an assistant message with reasoning and a tool call
but no text), so a fold over it can only produce a placeholder summary. Between two foldable blocks it
stays inside the span. [`blockIsEmpty`](blockIsEmpty.md) is the shared predicate.

A block that is illegal on its own splits the runs as well, judged by the same `foldRangeProblem` the
`apply` path runs: the step in flight when its assistant item carries text — the model calling `fhcxt`
itself, whose call has no result in the surface yet — makes every span containing it pairing-illegal.
Every span the hint names is therefore a span `apply` accepts.

---

[Folding](../learn/folding.md) · [Reference](index.md)
