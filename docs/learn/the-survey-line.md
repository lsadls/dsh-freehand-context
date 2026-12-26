# The survey line

One user-role message, emitted on the steps that have something to say and on no others. Silence is
the common case: a step whose surface is under the lines and whose last edit is already reported
appends nothing, because the line exists to prompt a decision, not to price every request.

It is written as an instruction, because it arrives as a user turn: a tool name is obeyed, while a
status line or a bare "survey" is read as housekeeping and ignored.

Typing `/fhcxt` triggers the same apply flow on demand without waiting for a threshold: the command
handler delivers the survey table itself (`deliverSurvey`), then enqueues a `source.kind:
"fhcxt-command"` follow-up containing that table so the main model's next step is one `fhcxt apply`
call. The follow-up deliberately does not start with `Call fhcxt apply at next step`, so `isSurveyItem`
(a text-prefix regex) never retires it; its non-`user` `source.kind` also keeps `isUserUtterance` false,
so the message itself stays foldable and never hijacks `apply`'s `Continue user's last request:` anchor
(which still names the person's last real utterance). On its first step the follow-up turn releases the
gate via `turnStarted()` and consumes a one-shot `skipNextStep()` flag, so pre-step runs adopt and
measurement as usual but does not inject a second survey table whose block numbers would also count the
follow-up message itself.

```text
Call fhcxt apply at next step | over budget
request=… aim=…
#1 …
…
hint:folds=[[from,to,""],…]
```

The message carries no wrapper tag. Host-side readers tell it apart by
`source.kind === "fhcxt-survey"`, and on the surface by the text head `Call fhcxt apply at next step`;
`SURVEY_LINE` still accepts the legacy heads `use fhcxt to compress now`, `Use fhcxt`, `[freehand]`,
`CURATE` and a legacy leading `<fhcxt-reminder>` tag so lines already on older surfaces stay survey
lines. Role alone does not tell it apart: the line is injected as a `user` turn,
so an unrecognised one reads as something the user asked for and outranks the system prompt in the
model's priority order — the plugin's "fold now" then comes back quoted as a user requirement.

| Segment                           | What it carries                                                                                                                                                                    |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Call fhcxt apply at next step`   | the call itself, named with its action. The arguments live in the tool's schema, which is resident on every request, so repeating them here would be a second copy that goes stale |
| `over budget` / `growth only: +N` | which trigger fired. The absolute size and the target are in the `survey` table (`request=` or `context=`, and `aim=`), so the line does not carry a second copy of them           |
| `delegated: …`                    | what the plugin did about the fold it issued                                                                                                                                       |
| `fhcxt status: …`                 | a refusal, a file edit's `before -> after` pair, or a delegated fold's outcome, announced once; a tool `apply` reports its own pair in the reply, so it adds no line               |

Everything the line deliberately does not carry is in the survey table, which the pre-step hook
appends to it after those lines: the size line with its `aim=`, the block lines and the `hint:` fold
spans. The table the model would have had to ask for with `fhcxt survey` is rendered on the spot, so
a step the plugin calls to curate folds from evidence it already has instead of spending a round
trip on a table the plugin can produce itself. A silent step carries no table either: the survey
costs tokens on every step that carries it, so it arrives with the trigger that needs it.

The trigger stays because it is the reason: a step told only "survey" has no ground for deciding
whether to fold now, while a step told `over budget` knows the surface as a whole is too big and a
step told `growth only: +N` knows the recent additions are the problem and the evidence still in use
must survive the edit. The size behind that verdict is one field in the table.

No path: the tool reads the session it is called from, so naming the file would be a second way to
say what the call already says.

`curateRepeatSteps` re-issues the line when the model ignores a standing trigger without growing the
context. A file edit or a delegated fold reports `fhcxt status:` instead; a tool `apply` already
answered with its change count and `before -> after` pair, so no status line repeats them. A refusal
repeats only when it says something new: the same refusal for another retry of the same bad edit stays
silent until an edit lands.

The line is an ordinary item and an ordinary block, and the plugin retires it on its own: `planEdits`
drops every survey line the model has already read, whatever the document wrote for it, because the
line is re-injected on the next step anyway. So `tailHint` never names one as a fold endpoint and a
survey line inside a fold range is swallowed for free (see [Blocks](blocks.md)).

The pre-step hook runs that retirement itself before it renders a fresh table, instead of waiting for
the next `apply`: left to `apply`, an ignored trigger would pile up one full survey table per firing
step. While the table's gate is armed, the hook neither retires the line nor injects a fresh one: the
model still owes an `apply` and needs those block numbers to write it, and a second table would
duplicate every number. Retirement and fresh injection resume once the gate opens. Only the survey
ranges of that plan are committed, so a superseded snapshot still waits for the edit the model asked
for.

The table inside the line is priced and folded as part of that one block: the next step's table lists
the previous injection as a single `survey` block, and retiring it removes the table with it.

The message is injected with `source.kind === "fhcxt-survey"`, which is what a host-side compactor
reads to tell this survey line from something the user typed.
