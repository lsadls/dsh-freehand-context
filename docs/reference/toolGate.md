# toolGate

`state.table` (`lib/table.js`) — the delivered survey table's lifecycle: the obligation a table
creates and the renumbering guard a committed fold leaves. `delivered(hasFoldSpan)` records a table
handed to the model (clears the guard, arms the gate when the table names a fold span);
`foldCommitted()` records a committed fold (sets the guard, releases the gate); `surfaceReplaced()`
clears the guard for a committed file edit or delegated fold; `turnStarted()` releases the gate;
`owed()` says whether the model owes an `apply`; `staleRefusal()` returns `run fhcxt survey before
retrying` while a committed fold's numbers are stale; `toolRefusal(name)` returns the reason to refuse
one call, or `null` when the call may run; `skipNextStep()` / `consumeStepSkip()` arm and consume a
one-shot skip of the pre-step survey line (`/fhcxt` carries the table in its follow-up message instead,
and `turnStarted()` has already released the gate by the time `step.js` consumes the skip).

While it is armed, every tool but `fhcxt` is refused; all three `fhcxt` actions pass. The table is
the one input a fold needs, so a step spent on another tool pays another cache break for a table
that goes stale meanwhile. The refusal is the hint the model reads instead, and it is one line with
nothing carried besides the way out: `only fhcxt may run: call fhcxt apply with the hint:folds
entries`. The table's size and the refused call's name are dropped — the model already holds the
table, and every extra word rides in the context it is trying to shrink.

`fhcxt` is exempt because a refused `apply` answers `run fhcxt survey before retrying` (the previous
fold renumbered the table): refusing that `survey` as well would leave the model no legal call at
all — `apply` refuses on stale numbers, `survey` refuses on the gate, and nothing releases either.

It is armed when the pre-step hook injects the survey table inside a survey line, and when the
model calls `fhcxt survey` itself; both are the same act — the model now holds a table it has not
folded. It is released by a committed `apply`, and by the first step of a new turn, because a new
user message ends the obligation the old table created. A table with no fold span arms nothing:
there would be no `apply` to release it, and the model would be refused every tool for the rest of
the turn.

The pre-step hook retires old survey lines and injects a fresh table only while the gate is open.
Retiring one while it is armed would leave the model owing an `apply` with no block numbers on the
surface, which is what made a rejected `apply` cost a second `survey` call; injecting a fresh table
while it is armed would stack two block-number tables. Both resume once the gate opens.

The rule lives here, in `lib/table.js`, and `deliverSurvey` is the one delivery both the pre-step
hook and the `survey` action take, so the `hint:` line the model reads and the gate's arming cannot
disagree; the plugin hands the verdict to the host in the `tools/pre-execute` waterfall (`index.js`),
which is where a `deny` stops the call before dispatch.

---

[The `fhcxt` tool](../learn/the-fhcxt-tool.md)
