# validateSummary

`validateSummary(summary, origin, workspace) → problems[]`. Advisory form check: a `Next:` line names
the remaining work, and body paths must appear verbatim in the folded text or exist on disk. The
`Next:` line itself is exempt from the path check (it names future work); paths and commands belong in
the conclusion, which is checked. Never blocks a fold; the caller reports remaining problems as
`Notes:`.

---

[Folding](../learn/folding.md) · [Reference](index.md)
