# The survey line is written as an instruction, not as a status report

The plugin injects one user-role message on the steps that have something to say, and it opens with
`Call fhcxt apply at next step`. It is phrased as an instruction because it arrives as a user turn: a tool
name is obeyed, while a status line or a "survey" is read as housekeeping and ignored. Silence is the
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
on the next step. It is injected with `source.kind === "fhcxt-survey"` so a host-side compactor can
tell it from something the user typed, and `isUserUtterance` therefore excludes it from the set a fold must go around.

## Amended

The size, the `aim` and the `hint:` spans moved to the `fhcxt survey` table. The line keeps the call
and the trigger: the instruction is what a step must obey, and the numbers are one call away, so
printing them on every curating step was a second copy rather than the instruction.

## Amended again

The message was then wrapped in a `<fhcxt-reminder>` / `</fhcxt-reminder>` tag pair. Being written as
an instruction only works if the model also knows _who_ wrote it: `source.kind` carries that for
host-side readers, but the surface renders as role and text alone, so an untagged line was read as a
user turn and placed above the system prompt in the model's priority order.

## Amended once more

The wrapper is gone. The message is an untagged `user`-role injection identified by
`source.kind === "fhcxt-survey"` and its text head `Call fhcxt apply at next step`; `isSurveyItem`'s
`SURVEY_LINE` regex still accepts a legacy leading tag, so lines already on older surfaces stay
survey lines rather than becoming evidence.

## Renamed

The reminder line is now the survey line (`surveyText`, `state.survey`, `source.kind === "fhcxt-survey"`).

## Amended: the head names the call

The head was `use fhcxt to compress now`, which a model read as a status line and ignored. It is now
`Call fhcxt apply at next step`: the tool and the action are both in the text, which matches what the
appended table already makes possible. `SURVEY_LINE` still accepts the old head, so lines already on
older surfaces stay survey lines.
