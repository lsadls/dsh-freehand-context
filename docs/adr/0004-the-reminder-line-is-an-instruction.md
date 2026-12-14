# The reminder line is written as an instruction, not as a status report

The plugin injects one user-role message on the steps that have something to say, and it opens with
`use fhcxt to compress now`. It is phrased as an instruction because it arrives as a user turn: a tool
name is obeyed, while a status line or a "reminder" is read as housekeeping and ignored. Silence is the
common case — a step under the thresholds whose last edit is already reported appends nothing, because
the line exists to prompt a decision, not to price every request.

## Considered Options

A status line carrying the foldable size, the biggest blocks and the per-role split is the natural
shape for a meter, and it was the first one. All three duplicate the `survey` table the persona makes
the next step, and they were paid on every curating step for a second copy of data one call away. What
the line keeps is what no other surface prints: the trigger and its size, the `aim`, and the `hint:`
spans that name the action and the range in the same sentence.

## Consequences

The line is an ordinary item the model may prune, but never a fold endpoint, because it is re-injected
on the next step. It is injected with `source.kind === "fhcxt-reminder"` so a host-side compactor can
tell it from something the user typed, and `isUserUtterance` therefore excludes it from the set a fold must go around.

## Amended

The size, the `aim` and the `hint:` spans moved to the `fhcxt survey` table. The line keeps the call
and the trigger: the instruction is what a step must obey, and the numbers are one call away, so
printing them on every curating step was a second copy rather than the instruction.

## Amended again

The message is now wrapped in `<fhcxt-reminder>` / `</fhcxt-reminder>`. Being written as an
instruction only works if the model also knows _who_ wrote it: `source.kind` carries that for host-side
readers, but the surface renders as role and text alone, so an untagged line was read as a user turn
and placed above the system prompt in the model's priority order. The tag costs two lines on the steps
that speak and nothing on the steps that stay silent, which is the same bargain the rest of the line
already makes. `isReminderItem` skips an optional leading tag, so lines already on older surfaces stay
reminder lines rather than becoming evidence.
