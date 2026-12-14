# Limits

- Assistant replies cannot be rewritten in place, only covered by a span; a tool result can be
  shortened but not dropped alone (its call would remain unanswered).
- Existing items cannot be reordered in place; rewrite the span with `replaces` instead.
- A user message is never emptied: emptying one deletes a command, so that edit is refused.
- Images are not handled; there is no cost column (DSH keeps no universal price table).

---

[All concepts](index.md) · [Reference](../reference/index.md)
