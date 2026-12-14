# Edits are resolved by position, not by arithmetic

A span is looked up by the two ids' positions on the _current_ surface, and `sourceEventSeqs` is
exactly the nodes between them. A second edit over a node the first edit produced therefore works:
that node is simply the next link. An id the model could not have seen — appended after the mirror
it read — is refused instead of guessed, and those newer nodes are never treated as deleted.
Carrying one of them as an unchanged `{seq}` entry is a no-op and is accepted, so a file edit is not
refused over an id it never touched.

A refusal is atomic: nothing is half-applied, and the bytes the model wrote stay in the file so the
fixed version can be sent as a whole. The reason travels on the `fhcxt status:` line; the same
refusal is announced once, not on every retry.

---

[All concepts](index.md) · [Reference](../reference/index.md)
