# isUserUtterance

`isUserUtterance(item) → boolean`. True for a real user message: role `user`, not a reminder line, and
`sourceKind` absent or `'user'`. The host stamps every user-role message with `source.kind` — `user` for
the person at the keyboard, anything else (`agent-instructions`, `skill-invocation`, `runtime-context`,
the plugin's own notes) for a snapshot some component injected — so the test is that stamp, not a list
of the plugin's kinds: a new kind would otherwise default to untouchable, which is how three
`AGENTS.md` snapshots and a consumed skill stayed in the request forever. A missing `sourceKind` counts
as a real message, because legacy events and hand-built surfaces predate the field.

An injected snapshot is editable history: a later one supersedes the whole document, and a consumed
skill is dead weight. The one exception is the workspace instructions in force, which
[`instructionAuthority`](instructionAuthority.md) names and the validators protect.

`renderSurvey` uses it to tell a ` user` block from the plugin's own ` note` history, and the plan
validator, the delegated plan parser and the tool's `apply` entry all use it: a user utterance is kept
verbatim and in order, so it is neither rewritten in place nor covered by a fold span.

---

[Limits](../learn/limits.md) · [Reference](index.md)
