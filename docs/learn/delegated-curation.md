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

## `/fhcxt`: on-demand full-context fold

The `/fhcxt` slash command (config `curateCommand`, default `'fhcxt'`, `''` disables it) runs a fold on
demand without opening a main-model turn: the host command registry calls its handler directly and
shows the result text to the user, so coming back after the main model's prompt cache expired costs
zero main-model input for the compression itself. The next user message then sends only the compressed
surface.

Unlike the automatic step delegation, `/fhcxt` needs neither `curateDelegation: true` nor a firing
threshold: it only requires `curateDelegationProvider` and `curateDelegationModel` (plus the `llm`
service). It builds the surface with `buildItems(session, 0)` — full item text plus tool-call arguments,
ignoring `maxItemChars` — and sends `curationPrompt(view, options, { fullText: true, targetTokens })` to
that auxiliary model. The reply is parsed by `parseCurationPlan` and committed through the same
`adopt()` seam; on success `state.table.delivered(false)` clears any pending survey gate and renumbering
guard. Handler errors return `{ kind: 'error', text }`, concurrent invocations on one session are
refused, and `invocation.signal` cancels the auxiliary stream. `lib/command.js` owns the handler;
`curateFull` in `lib/delegate.js` owns the call and commit.
