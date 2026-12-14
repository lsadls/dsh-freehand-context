# foldsToItems

`foldsToItems(view, folds) → items`. Turns `[{start, end, summary}]` (surface indexes) into the
`{seq}` / `{replaces}` item list an edit commits: kept items stay as `{seq}`, and each run becomes
one `replaces` entry. Kept items carry no `text`, which the edit path reads as "unchanged".

---

[Folding](../learn/folding.md) · [Reference](index.md)
