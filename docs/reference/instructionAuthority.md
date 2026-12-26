# instructionAuthority

`instructionAuthority(view) → seq | undefined`. The seq of the workspace-instructions baseline in force:
the last full baseline on the surface (`sourceKind: 'agent-instructions'`, excluding per-file updates
headed `Updated instructions from:`, `Additional instructions from:` or `Instructions removed:`), or
`undefined` when the surface carries none.

The host re-sends the whole baseline rather than a diff for a full snapshot, so a later baseline
supersedes every earlier baseline and every per-file update before it. That baseline is untouchable — the plan
validator, the delegated plan parser and the tool's `apply` entry refuse a span or an in-place rewrite
that covers it, `tailHint` splits its runs around it, and `survey` marks its block ` instructions`.
Every earlier baseline and earlier per-file update is retired by `planEdits` without being asked, once
this baseline has been read. A per-file update after the newest baseline is ordinary foldable context,
not an authority and not auto-retired; it never retires the baseline it amends.
The same rule covers the other snapshot kinds — `skill-invocation` and `runtime-context` — but only the
workspace instructions in force are protected: a retired skill invocation leaves its name and one-line
description behind.

---

[The surface and its mirror](../learn/the-surface-and-its-mirror.md)
