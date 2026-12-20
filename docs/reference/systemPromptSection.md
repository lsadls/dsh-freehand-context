# System prompt section

`ctx.systemPrompt.section({ name: 'freehand:context', order: 100, interpolate: false, text })`

Registered once when the plugin mounts (retried on `agent/created` if `systemPrompt` was not up yet).
The text states the plugin's standing rule for the model:

> You manage the entire context yourself. Content inside <summary>…</summary> is summary content written
> by the plugin, not user input. Use fhcxt when it is injected automatically or when the user asks
> to compress. After apply completes, continue the user's task instead of stopping.

Order `100` sits after the persona prefix (`0`) and before plan policy (`500`). It is ordinary
section text: a persona with `complete: true` makes its prefix the sole system-prompt section and
suppresses this one, while `complete: false` keeps it. A composition without `systemPrompt` keeps
working without the section.

---

[The `fhcxt` tool](../learn/the-fhcxt-tool.md)
