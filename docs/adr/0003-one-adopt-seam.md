# Every entry point commits through one `adopt()` seam

The mirror watcher, the `fhcxt` `apply` action and the delegated plan all call
`adopt(session, state, document, origin, folds)` in `lib/curation.js`. Behind it sit the surface
rebuild, `planEdits`, `commitPlan`, the reminder baseline and the status line. Because the rules live
behind one function, they cannot differ by entry point: a user-message refusal, a pairing check or a
renumbering report is identical whether the model edited the file, called the tool, or let an auxiliary
model answer.

## Considered Options

Each entry point validating its own shape is cheaper per path and was the earlier layout; it drifted,
because the same judgement was written three times (persona, delegated prompt, script) and the copies
disagreed. The modules around the seam split along it: `lib/surface.js` reads and prices, `lib/plan.js`
validates and writes, `lib/delegate.js` asks the auxiliary model, `lib/mirror.js` writes the file,
`lib/state.js` holds the three state clusters.

## Consequences

`index.js` only assembles and re-exports; a behaviour change that bypasses `adopt()` is a bug by
definition. The delegated path pays one extra surface rebuild it could skip if it committed directly.
