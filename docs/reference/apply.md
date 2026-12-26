# apply

`apply(ctx, config) → void`. The Host entry: mounts the mirror, the survey line, the `fhcxt` tool, the
`/fhcxt-aux` slash command (unless `curateCommand` is `''` and provided the `commands` service is present),
and the optional delegation.

The main-model `/fhcxt` slash command is registered independently of `curateCommand` whenever the
`commands` service is present. Its handler runs `deliverSurvey` immediately (no auxiliary model, no
survey tool round); when the table carries `hint:folds=`, it queues a `source.kind: 'fhcxt-command'`
follow-up message containing the table and an instruction to call `fhcxt apply` once, then opens a
main-model turn whose first step consumes a one-shot pre-step survey skip so no second (differently
numbered) table is injected alongside the follow-up's table. The `fhcxt-command` source keeps the
message non-survey for retirement and non-user for `isUserUtterance`, so it stays foldable and never
replaces the real last user request in `apply`'s continuation anchor. When nothing is foldable it
reports so without waking the model. `/fhcxt` rejects non-empty arguments and calls made while the
agent is running a turn.

---

[The surface and its mirror](../learn/the-surface-and-its-mirror.md)
