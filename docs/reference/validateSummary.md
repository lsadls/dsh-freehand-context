# validateSummary

`validateSummary(summary, origin, workspace) → problems[]`. Advisory form check: a `next:` line, an
optional `open:` line whose commands must appear verbatim in the folded text, and named body paths
appearing verbatim in the folded text or existing on disk. An `open:` path is a retrieval pointer and
is not checked against the disk: a missing file says nothing about the fold and the note only adds
noise to the applied status. Never blocks a fold; the caller reports remaining problems as `Notes:`.

---

[Folding](../learn/folding.md) · [Reference](index.md)
