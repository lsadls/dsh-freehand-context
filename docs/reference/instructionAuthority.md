# instructionAuthority

`instructionAuthority(view) → seq | undefined`. The seq of the workspace-instructions baseline in force:
the last item on the surface carrying `sourceKind: 'agent-instructions'` and `baseline: true` (copied
from the host's `message.source.baseline === true` stamp, which the host puts on full baselines but not
on per-file reconciliation notices such as `Updated instructions from: ...`), or `undefined` when the
surface carries none.

The host re-sends the whole baseline rather than a diff for a full snapshot, so a later baseline
supersedes every earlier baseline and every per-file update before it. That baseline is untouchable — the plan
validator, the delegated plan parser and the tool's `apply` entry refuse a span or an in-place rewrite
that covers it, `tailHint` splits its runs around it, and `survey` marks its block ` instructions`.
Every earlier baseline and earlier per-file update is retired by `planEdits` without being asked, once
this baseline has been read. A per-file update after the newest baseline is ordinary foldable context,
not an authority; it never retires the baseline it amends. In addition, the pre-step hook (`lib/step.js`)
retires superseded instruction items automatically after `await next()` when that waterfall's returned
`messages` carry a fresh `source.baseline === true` message (the host `dsh-agent-instructions` hook inserts
one there after `apply` removed the last visible baseline node), before the model request is sent — so an
old `Updated instructions` notice is not left behind waiting for another `apply`. The pre-step retires
the same superseded items once a full baseline on the surface is already in the model's last mirror view.
Both automatic paths skip when the delivered-table gate is armed (`state.table.owed()`).
The same rule covers the other snapshot kinds — `skill-invocation` and `runtime-context` — but only the
workspace instructions in force are protected: a retired skill invocation leaves its name and one-line
description behind.

---

[The surface and its mirror](../learn/the-surface-and-its-mirror.md)
