# Limits

- Assistant replies cannot be rewritten in place, only covered by a span; a tool result can be
  shortened but not dropped alone (its call would remain unanswered).
- Existing items cannot be reordered in place; rewrite the span with `replaces` instead.
- A user message is never rewritten and never covered by a fold: it is kept verbatim and in order, so
  both an in-place edit and a span containing it are refused.
- Images are not handled; there is no cost column (DSH keeps no universal price table).

---

[All concepts](index.md) · [Reference](../reference/index.md)
