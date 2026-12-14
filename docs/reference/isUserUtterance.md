# isUserUtterance

`isUserUtterance(item) → boolean`. True for a real user message: role `user`, not a meter line, and
`sourceKind` is not one of the plugin's own kinds (`freehand-prune`, `freehand-edit`,
`fhcxt-reminder`). A missing `sourceKind` counts as a real message, because legacy events and
hand-built surfaces predate the field.

The plan validator, the delegated plan parser and the tool's `apply` entry all use this predicate:
a user utterance is kept verbatim and in order, so it is neither rewritten in place nor covered by a
fold span. Plugin summaries remain editable history.

---

[Limits](../learn/limits.md) · [Reference](index.md)
