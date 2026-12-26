# Folding

Folding a block run replaces it with one message: the summary. What survives is the minimum the next
step needs — conclusions, `path:line` references, re-runnable commands, open work. The summary form
is advisory: conclusions only — what holds now, with the paths and commands it depends on, and any
work still open; no `Next:` line and no narration of what happened. Nothing checks the summary against
that shape: an applied fold never comes back with a note, because restating the problem costs as much
output as writing the summary again.

A real user message is never part of a summary: it stays verbatim and in order, so a fold is split
around it. Two shapes only: fold to the end, or fold from the earliest tool-bearing block and keep a
short tail.

A snapshot is the exception that proves the rule. The host re-sends a whole snapshot — the workspace
instructions, a skill invocation, a runtime-context block — so a later copy of a kind supersedes every
earlier one: `planEdits` retires the old copies without being asked — a prompt rule would be one more
thing to remember and one more way to fail. Of the newest copy, the workspace instructions stay whole,
protected by the validators and marked ` instructions` in `survey`; a skill invocation is kept as its
name and the first sentence of its description, because a consumed skill's text is dead weight while
which skill was loaded and what it was for is worth a line. Nothing is retired before the newest copy of that kind has
been read, because until then the old copy is what the model is working under.

For `agent-instructions`, only a full baseline — stamped `source.baseline: true` by the host — is the
copy in force: per-file reconciliation notices (`Updated instructions from:`, `Additional instructions
from:`, `Instructions removed:`) carry `changes` without `baseline`, amend one file rather than replacing
the baseline, and never displace or retire the baseline. Once a newer full baseline is present in the
model's last mirror view, every earlier baseline and earlier per-file notice retires through `planEdits`.
Because `apply` replacing the last `baseline: true` node causes the host's `dsh-agent-instructions` hook
to splice a fresh full baseline into `decision.messages` inside `agent/pre-step` (after `next()`), the
pre-step hook also retires all instruction items on the current surface that precede that incoming
baseline right after `await next()` — cleaning old `Updated instructions` notices in the very request
that delivers the fresh baseline, without waiting for another `apply` (and skipping while the table gate
is owed).

A summary is already the compressed form of what it replaced, so nothing folds one on its own: the
hint and the delegated listing trim a folded block from every range endpoint, and a summary of a
summary carries less while costing another answer. A note is a user-role item whose `sourceKind` is not
`user` — the stamp is the signal, since a surface item never carries the mirror's `replaces` field — and
`commitPlan` wraps a fold's summary text in `<summary>…</summary>` so the transcript still shows which user-role lines
are the plugin's own. When a `tokenMeter` with `estimateMessage` is supplied, `commitPlan` also commits a
log-only `compaction/prune` shadow-price event together with each surface `replace` (both ranges and
in-place edits) in one atomic `session.append` batch, pricing only an exact current surface span (never
the mirror's fallback list) so a refused replacement never leaves an orphan shadow-price event behind.
Token-meter's `contextPressure` and `contextBreakdown` projections fold an
unclaimed replacement at zero delta; the adjacent claim makes the UI's context meter and system/tools/
message breakdown shrink immediately, without waiting for another model request's `usage` report.
A note leaves the request only when a later fold's
span covers it — one that sits between blocks being folded is subsumed by the range. A note no range
ever covers therefore stays; it is small by construction, which is the cheaper side of the trade.
Prompt cache is matched by prefix, so a fold's cost is everything below its first folded block — a
shallow fold comes back over the line next step and pays a second cache break.
