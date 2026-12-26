# Delegated curation

With `curateDelegation` on, a firing survey line asks an auxiliary model for fold ranges instead of
instructing the main one. The plugin validates the plan through the same `adopt()` path a file edit
takes and reports `fhcxt status:`; a bad plan is refused as a whole. It costs one extra request per
firing and needs a provider and model that can answer, so it is off by default.

## One seam

`lib/curation.js` owns the commit path behind `createCuration({ options, debug, write, estimate }) →
{ adopt }`. The file watcher, `fhcxt apply`, and the delegated plan all call `adopt(session, state,
document, origin, folds)`; behind it sit the surface rebuild, `planEdits`, `commitPlan`, the survey
baseline, and the status line. The rules therefore cannot differ by entry point. The surrounding
modules split along that seam: `lib/surface.js` reads the surface, `lib/sizing.js` prices it,
`lib/blocks.js` numbers blocks and judges a fold range, `lib/foldIntake.js` turns proposed folds into
accepted ones and refuses the rest in the asking entry point's voice, `lib/plan.js` validates and
writes, `lib/delegate.js` asks the auxiliary model, `lib/mirror.js` writes the file, `lib/tool.js`
holds the `fhcxt` tool, `lib/step.js` the pre-step hook, `lib/table.js` the delivered survey table's
lifecycle, `lib/state.js` holds the three state clusters, and `index.js` only assembles them and
re-exports the public names.

## `/fhcxt-aux`: on-demand fold by the auxiliary model

The `/fhcxt-aux` slash command (config `curateCommand`, default `'fhcxt-aux'`, `''` disables it) runs a
fold on demand without opening a main-model turn: the host command registry calls its handler directly
and shows the result text to the user, so coming back after the main model's prompt cache expired costs
zero main-model input for the compression itself. The next user message then sends only the compressed
surface.

It runs the ordinary fhcxt loop on an auxiliary model instead of a bespoke JSON-plan protocol:

1. The plugin executes `fhcxt survey` itself through the real tool (`deliverSurvey`), and builds the
   full untruncated context by block (`buildItems(session, 0)` including tool-call arguments, ignoring
   `maxItemChars`). If `tailHint` names no foldable span it stops before calling any model.
2. It calls the chosen model with `system` + `tools: [fhcxt schema]` and a user message carrying the
   survey table plus that full context, asking it to compress with one `fhcxt` `apply` tool call aimed
   near `commandTargetTokens` tokens.
3. It loops (at most 6 rounds): prose-only replies get nudged back to tool calls; `survey`, `recall` and
   refused `apply` results go back as `role: 'tool'` messages (`toolCallId` preserved); the loop stops
   on the first `apply` with `ok: true`. Because `apply` commits with `origin: 'tool'`, `APPLY_VOICE`
   skips and names bad entries while committing legal ones, and the next pre-step emits no fresh status
   or survey table for it.

Model choice: `/fhcxt-aux` with empty input resolves the host's shared `auxiliary-model` setting
(`ctx.auxiliaryModel.config.model.get()` — a fixed `{ provider, model }` is used directly; `'automatic'`
takes `candidates[0]`). With no usable shared setting it falls back to `curateDelegationProvider` and
`curateDelegationModel`. `/fhcxt-aux <provider>/<model>` uses that exact route (split on the first `/`,
so `magpie/group/hy4f` is provider `magpie` and model `group/hy4f`); anything else non-empty without a
valid split is refused. When `llm.prepareCall` exists the route is bound once and each round dispatches
through the returned call's `stream()`; otherwise requests go straight to `llm.stream`. The stream
collector treats a terminal `finish` of `error`/`aborted` as a failure, not an empty reply.

Both the successful exit and every failure exit after `survey` clear `state.table` (`delivered(false)`)
and fresh status (`status.set(null, false)`) so the main model is never gated behind a table only the
auxiliary model saw. The handler also refuses while `agent.status === 'running'`, serializes concurrent
invocations per session, and forwards `invocation.signal` for cancellation. `lib/command.js` owns the
handler; `curateFull` in `lib/delegate.js` owns the loop.
