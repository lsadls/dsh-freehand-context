# A commit is a durable surface replacement, not a request rewrite

`buildRequest()` deep-freezes `messages` and the `llm/stream` waterfall's `next()` takes no
replacement arguments, so no plugin can rewrite a request in flight. A fold therefore commits the way
DSH's own compaction does: `session.append('user/message', message, { surfaceOp: { op: 'replace',
startSeq, endSeq }, sourceEventSeqs })`. Every later concept follows from this — an edit is replayable
(a replayed session reaches the same surface without the plugin), visible (the conversation shows what
was kept) and priced immediately by `ctx.tokenMeter`, which is what the reminder line reports.

## Considered Options

Upstream Freehand writes `transcript.json` and sends it, which is why the file-shaped interface looks
natural here. That path is closed in DSH: the request is frozen before a plugin sees it. Editing the
mirror and hoping the next `buildRequest()` picks it up fails for the same reason — the mirror is
rebuilt from the surface, never the other way round.

## Consequences

The mirror (`~/.dsh/fhcxt/<sessionId>/context.json`) is a convenience and cannot be the source of
truth, so every read of it must be re-validated against the current surface by `seq`.
