# The reminder line

One user-role message, emitted on the steps that have something to say and on no others. Silence is
the common case: a step whose surface is under the lines and whose last edit is already reported
appends nothing, because the line exists to prompt a decision, not to price every request.

It is written as an instruction, because it arrives as a user turn: a tool name is obeyed, while a
status line or a "reminder" is read as housekeeping and ignored.

```text
use fhcxt to compress now | over budget: 171,859; aim: 21k | hint:#1-#207
```

| Segment                              | What it carries                                                                                                                                                                                                                                                                      |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `use fhcxt to compress now`          | the call itself. The arguments live in the tool's schema, which is resident on every request, so repeating them here would be a second copy that goes stale                                                                                                                          |
| `over budget: N` / `growth only: +N` | that a trigger fired and at what size. The threshold itself is omitted: the model cannot act on the line, only on the size, and the survey's `request=` carries the same number with more context                                                                                    |
| `aim: N`                             | the target, which no other surface prints. Without it a model folds until the trigger line is behind it and stops                                                                                                                                                                    |
| `hint:#a-#b` / `hint:#a-#b,#c-#d`    | every foldable run, first through last; real user messages split the surface and no span crosses one. The span is the instruction; the cache cost is not printed, because a fold is the only way a block leaves the request and the extra token figure only competes with the survey |

Three things deliberately do not appear: the foldable size, the biggest blocks, and the per-role
split. All three are in the `fhcxt survey` table the persona makes the next step, so repeating them
here paid on every curating step for a second copy of data one call away. `hint:` stays because it is the instruction: it names the action and the
span in the same line, and a step that has to call `survey` first has already spent the call. The
survey prints the same field, so a compression the user asked for has the spans too.

No path: the tool reads the session it is called from, so naming the file would be a second way to
say what the call already says.

`curateRepeatSteps` re-issues the line when the model ignores a standing trigger without growing the
context. A step that applied an edit, or a delegated fold, reports `fhcxt status:` instead, and a
refusal repeats only when it says something new: the same refusal for another retry of the same bad
edit stays silent until an edit lands.

The line is an ordinary item: the model may shorten or prune it like anything else. It is not a
block, though — a reminder line is re-injected on the next step, so it can never be a fold endpoint (see
[Blocks](blocks.md)).

The message is injected with `source.kind === "fhcxt-reminder"`, which is what a host-side compactor
reads to tell this reminder line from something the user typed.

---

[All concepts](index.md) · [Reference](../reference/index.md)
