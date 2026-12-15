# isSurveyItem

`isSurveyItem(item) → boolean`. True for the mirror's own survey lines. User text that merely starts
with a marker is not one.

The head is matched as a whole phrase: `Call fhcxt apply at next step` (the survey line), `fhcxt status:`,
and the legacy `use fhcxt to compress now`, `Use fhcxt`, `[freehand]` and `CURATE` forms. `SURVEY_LINE` still accepts a legacy
leading `<fhcxt-reminder>` tag, so both the untagged message this version writes and the tagged one
older surfaces carry are recognised. A regex anchored on a colon missed every
survey line this version used to write, so survey lines were counted as surface evidence.

---

[The survey line](../learn/the-survey-line.md)
