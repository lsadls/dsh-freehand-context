# isMeterItem

`isMeterItem(item) → boolean`. True for the mirror's own meter lines. User text that merely starts
with a marker is not one.

The head is matched as a whole phrase: `use fhcxt to compress now` (the notice), `fhcxt status:`,
and the legacy `Use fhcxt`, `[freehand]` and `CURATE` forms. A regex anchored on a colon missed every
notice this version used to write, so notices were counted as surface evidence.

---

[The notice line](../learn/the-meter-line.md) · [Reference](index.md)
