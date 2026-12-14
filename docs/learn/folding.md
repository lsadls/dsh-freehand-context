# Folding

Folding a block run replaces it with one message: the summary. What survives is the minimum the next
step needs — conclusions, `path:line` references, re-runnable commands, open work. The summary form
is advisory: a `Next:` line names the remaining work, then the conclusion carries paths and commands
inline. Nothing checks the summary against that shape: an applied fold never comes back with a note,
because restating the problem costs as much output as writing the summary again.

A real user message is never part of a summary: it stays verbatim and in order, so a fold is split
around it. Two shapes only: fold to the end, or fold from the earliest tool-bearing block and keep a
short tail.
Prompt cache is matched by prefix, so a fold's cost is everything below its first folded block — a
shallow fold comes back over the line next step and pays a second cache break.

---

[All concepts](index.md) · [Reference](../reference/index.md)
