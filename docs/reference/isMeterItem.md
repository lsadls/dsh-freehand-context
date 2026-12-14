# isMeterItem

`isMeterItem(item) → boolean`. True for the mirror's own meter lines. User text that merely starts
with a marker is not one.

The head is matched as a whole word: `Use fhcxt` (the notice), `fhcxt status:`, and the legacy
`[freehand]` / `CURATE` forms. The colon is not required — a regex anchored on `Use fhcxt: ` missed
every notice this version writes, so notices were counted as surface evidence.

---

[The notice line](../learn/the-meter-line.md) · [Reference](index.md)
