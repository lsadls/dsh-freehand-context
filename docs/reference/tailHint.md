# tailHint

`tailHint(view) → string`. `hint:#a-#b (Xk re-sent)`: the whole foldable span, first block through
last. Context is a summary chain, so a block no fold swallowed stays in the request and is re-sent
every step; a suffix that merely reaches the meter's `aim` keeps the oldest blocks and buys one more
meter line. The start is therefore always the first foldable block.

Meter blocks are never an endpoint but do count in `(Xk re-sent)`: cache is matched by prefix, so a
meter line inside the folded prefix is re-sent with it.

---

[Folding](../learn/folding.md) · [Reference](index.md)
