# planEdits

`planEdits({ view, document, knownSeqs }) → plan | { reject }`. Parses an edited mirror
document into a plan, refusing as a whole: unknown or repeated `seq`, a backwards or pair-splitting
span, a span covering a user message, rewriting a user message in place, an added item that is not
`user`, and in-place reordering. A user message omitted from the document is kept automatically
rather than dropped into a fold, and an assistant reply named for an in-place rewrite is skipped. A
`replaces` span's legality — instruction snapshot in force, user utterance, separated tool call — is
the shared `spanProblem` judgement from `lib/blocks.js`; this module only words the refusal in seqs.

`view` is the current surface, `document` the parsed file, and `knownSeqs` the id set of the mirror
the model read.

A successful plan is `{ edits, ranges, adds }`: no notes, because an applied edit's status carries the
outcome alone and every refusal states its own reason. A range may carry `auto: true`, which marks a
retired snapshot rather than a fold the model asked for; `commitPlan` writes it with
`source.kind: 'freehand-collapse'` instead of `'freehand-prune'` and the summary `a superseded
snapshot retired by the plugin`; a retirement that leaves no text writes an empty line (no
placeholder). A survey line carries `auto: 'survey'` instead: it retires the same way, with the
summary `a survey line retired by the plugin`, and it never shares a range with a snapshot, so
each retirement says what it retired.

Survey lines are retired here for the same reason the snapshots are: the plugin re-injects the line
every step, so an old copy is dead weight whether or not the model kept it. Only a survey line inside
`knownSeqs` is touched — the model has to have read it — and keeping it or rewriting it changes
nothing, because the whole block is replaced by an empty line. That is why
[`tailHint`](tailHint.md) never names a survey line as a fold endpoint.

The pre-step hook commits these survey ranges on its own before injecting a new table, so an
ignored trigger does not accumulate one table per firing step; a superseded snapshot is still left
for the edit the model asked for.

Superseded snapshots are retired here rather than by a prompt rule. The host re-sends a whole snapshot,
so only the newest copy of each kind — `agent-instructions`, `skill-invocation`, `runtime-context` —
is in force: every earlier copy is folded into a range of its own, whether or not the model kept it,
because an old copy can never be needed again. Nothing is retired until the newest copy of that kind is
inside `knownSeqs` — before that, the old copy is what the model is working under. Of the newest copy,
a skill invocation is retired too but leaves its name and one-line description (`skill: <name> — <the
first sentence under its heading>`, capped at 160 characters, or `skill: <name>` when the text carries
none, or the whole snapshot when the host stamped no name); the workspace instructions and a
runtime-context block stay whole. A span or an in-place rewrite covering the instructions in force is
refused; an in-place rewrite of a snapshot being retired is skipped, because its range replaces the
whole block and the same seq would be written twice.

For `agent-instructions`, "newest copy" means the newest full baseline (`baseline: true` on the mirror
item, from the host's `source.baseline === true` stamp, never a per-file `Updated instructions from:` /
`Additional instructions from:` / `Instructions removed:` notice): earlier per-file notices retire
alongside earlier baselines once that baseline is in `knownSeqs`, and a notice after the baseline never
displaces or retires the baseline. A fresh baseline still arriving in `decision.messages` during
pre-step is handled separately by `lib/step.js` before the request is sent.

A `{seq}` entry that merely keeps an item outside `knownSeqs` is a no-op and is accepted — the id
cannot be dropped anyway, so refusing it would cost the whole edit for nothing. Rewriting such an
item's text, or naming it as a `replaces` endpoint, is still refused: the model never read it, and the
refusal points at `fhcxt survey` for the ids as the surface has them now.

---

[Edits are resolved by position, not by arithmetic](../learn/edits-are-resolved-by-position-not-by-arithmetic.md)
