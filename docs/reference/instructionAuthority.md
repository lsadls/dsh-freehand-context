# instructionAuthority

`instructionAuthority(view) → seq | undefined`. The seq of the workspace-instructions snapshot in force:
the last item on the surface whose `sourceKind` is `agent-instructions`, or `undefined` when the surface
carries none.

The host re-sends the whole document rather than a diff, so a later snapshot supersedes every earlier
one and only the last is the authority the model is working under. That one is untouchable — the plan
validator, the delegated plan parser and the tool's `apply` entry refuse a span or an in-place rewrite
that covers it, `tailHint` splits its runs around it, and `survey` marks its block ` instructions`.
Every earlier copy is retired by `planEdits` without being asked, once this snapshot has been read.
The same rule covers the other snapshot kinds — `skill-invocation` and `runtime-context` — but only the
workspace instructions in force are protected: a retired skill invocation leaves its name and one-line
description behind.

---

[The surface and its mirror](../learn/the-surface-and-its-mirror.md) · [Reference](index.md)
