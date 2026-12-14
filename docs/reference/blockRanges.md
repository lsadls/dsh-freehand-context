# blockRanges

`blockRanges(view) → [{ start, end, reminder }]`. Smallest foldable units in view order: an assistant
call plus every result answering it is one block. `start`/`end` are indexes into `view`; block
number is the position plus one.

---

[Blocks](../learn/blocks.md) · [Reference](index.md)
