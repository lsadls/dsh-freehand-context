# cacheTailNote

`cacheTailNote(view, folds) → string`. What a plan keeps below its last folded block, phrased as
`; tail #a-#b (Xk) pre-filled uncached once after the edit`. Empty when the plan folds to the end.

The blocks the note names are the live remainder, not leftovers of the fold: folding rewrites the
cached prefix at the first folded block, so these blocks cannot be matched from cache in the request
that carries the edit and are pre-filled once. They stay in the request either way, so the note
reports a one-time cost rather than a duplicate send.

---

[Folding](../learn/folding.md) · [Reference](index.md)
