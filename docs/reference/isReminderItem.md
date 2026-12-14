# isReminderItem

`isReminderItem(item) → boolean`. True for the mirror's own reminder lines. User text that merely starts
with a marker is not one.

The head is matched as a whole phrase: `use fhcxt to compress now` (the reminder line), `fhcxt status:`,
and the legacy `Use fhcxt`, `[freehand]` and `CURATE` forms. A leading `<fhcxt-reminder>` line is
skipped, so both the tagged message this version writes and the untagged one older surfaces carry are
recognised. A regex anchored on a colon missed every
reminder line this version used to write, so reminder lines were counted as surface evidence.

---

[The reminder line](../learn/the-reminder-line.md) · [Reference](index.md)
