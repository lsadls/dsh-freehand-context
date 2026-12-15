# toolGate

`state.gate` — the obligation a delivered survey table creates. `arm({ blocks, tokens })` records the
table the model was handed; `release()` drops it; `refusal(name, args)` returns the reason to refuse
one call, or `null` when the call may run.

While it is armed, only `fhcxt` with `action: 'apply'` passes. The table is the one input a fold
needs, so a step spent on another tool pays another cache break for a table that goes stale
meanwhile. The refusal is the hint the model reads instead: it names the table's size
(`7 blocks, 5.0k tok`) so a retry needs no `survey`, names the call that was refused, and says what
to do — call `fhcxt` with `action: "apply"` and the `hint:folds` entries.

It is armed when the pre-step hook injects the survey table inside a reminder line, and when the
model calls `fhcxt survey` itself; both are the same act — the model now holds a table it has not
folded. It is released by a committed `apply`, and by the first step of a new turn, because a new
user message ends the obligation the old table created. A table with no fold span arms nothing:
there would be no `apply` to release it, and the model would be refused every tool for the rest of
the turn.

The rule lives here, in `lib/state.js`; the plugin hands the verdict to the host in the
`tools/pre-execute` waterfall (`index.js`), which is where a `deny` stops the call before dispatch.

---

[The `fhcxt` tool](../learn/the-fhcxt-tool.md) · [Reference](index.md)
