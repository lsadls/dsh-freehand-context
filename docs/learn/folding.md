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

A summary is editable history, not evidence: it may be folded into a newer summary that carries its
conclusions forward. That is the only way an old one leaves the request — a fold replaces blocks, so a
summary nobody re-folds is a block that stays forever, and a run whose blocks are all folded is left
holding exactly one summary. Keeping old summaries verbatim is what made them accumulate one per run,
including the ones that name a stale path or only say `Next: none`.
Prompt cache is matched by prefix, so a fold's cost is everything below its first folded block — a
shallow fold comes back over the line next step and pays a second cache break.

---

[All concepts](index.md) · [Reference](../reference/index.md)
