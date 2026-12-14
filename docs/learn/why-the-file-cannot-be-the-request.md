# Why the file cannot be the request

Upstream Freehand writes `transcript.json` and sends it. DSH cannot: `buildRequest()` deep-freezes
`messages`, and the `llm/stream` waterfall's `next()` takes no replacement arguments. A plugin
cannot rewrite a request in flight.

So an edit is committed the way DSH's own compaction commits one: a durable surface replacement.

```js
// the shape of the commit, not runnable code: `message`, `startSeq` and `endSeq` come from the edit
session.append('user/message', message, {
  surfaceOp: { op: 'replace', startSeq, endSeq },
  sourceEventSeqs: [...every surface node the span covers],
})
```

Three consequences matter for every later concept: edits are **replayable** (a replayed session
reaches the same surface without the plugin), **visible** (the conversation shows what was kept),
and **priced immediately** (`ctx.tokenMeter` re-prices the surface), which is what the reminder line
reports.

---

[All concepts](index.md) · [Reference](../reference/index.md)
