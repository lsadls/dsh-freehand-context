/**
 * Curation: measuring the surface, and committing a plan against it.
 *
 * `createCuration` is the deep module here. Its interface is one method — `adopt(session, state,
 * document, origin, folds)` in, `{ ok, rejected }` out — and behind it sit the whole commit path: the
 * surface is rebuilt, `planEdits` validates the plan, `commitPlan` writes the replacements, the survey
 * baseline is re-armed, and the status line is published. The `fhcxt` tool, the delegated fold and the
 * file watcher all cross this one seam, so the rules cannot differ between them.
 *
 * @module lib/curation
 */
import { clearFoldedTable } from './blocks.js'
import { buildItems, contextBreakdown, grouped, surfaceTokens } from './surface.js'
import { commitPlan, planEdits } from './plan.js'

/** Block numbers (`#a-#b`) of the spans a plan folded, for debug logs and `status.delegation`. */
export function foldBlocks(folds) {
  if (!Array.isArray(folds) || folds.length === 0) return 'no ranges'
  const shown = folds.slice(0, 6).map(fold => `#${fold.fromBlock}-#${fold.toBlock}`)
  const extra = folds.length - shown.length
  return `${shown.join(', ')}${extra > 0 ? `, +${extra} more` : ''}`
}

/** `121-133, 314-318` for a delegated plan, capped so a long plan still fits one survey line. */
export function foldRanges(folds) {
  if (!Array.isArray(folds) || folds.length === 0) return 'no ranges'
  const shown = folds.slice(0, 6).map(fold => `${fold.from}-${fold.to}`)
  const extra = folds.length - shown.length
  return `${shown.join(', ')}${extra > 0 ? `, +${extra} more` : ''}`
}

/**
 * Estimate the surface size, and collect the harness's per-seq prices while doing it.
 *
 * The estimate is a result, not a write: the caller decides when the survey adopts a measurement, which
 * is what lets the delegated path measure twice (probe, then after the fold) without the first
 * measurement leaking into the second.
 * @param session - session to measure.
 * @param state - session state, read for the host's `tokenMeter` and the last measurement.
 * @param items - surface items; defaults to the last mirror.
 * @returns `{ contextTokens, totalTokens?, nodes, breakdown }`, plus `contextWindow` when the host
 *   reports one. `totalTokens` is the token meter's request pressure (request plus response), the
 *   figure the `apply` reply's `after` uses.
 */
export function estimate(session, state, items = state.surface.view ?? []) {
  const heuristic = Math.ceil(items.reduce((total, item) => total + (item.text?.length ?? 0), 0) / 3.6)
  const known = { nodes: state.survey.nodes, breakdown: state.survey.breakdown }
  if (state.tokenMeter === null) return { contextTokens: heuristic, ...known }
  try {
    const measurement = state.tokenMeter.measure(session)
    const contextTokens = measurement.surfaceTokens || measurement.totalTokens || heuristic
    // Per-message prices from the harness. Projection nodes (images, files) carry their routed
    // cost; text nodes may be heuristics, so the total is anchored to `context`, not summed.
    const nodes = new Map()
    for (const node of Array.isArray(measurement.nodes) ? measurement.nodes : []) {
      if (Number.isFinite(node?.tokens)) nodes.set(node.seq, node.tokens)
    }
    let contextWindow
    try {
      contextWindow = state.tokenMeter.contextPressure(session).contextWindow
    } catch {
      contextWindow = undefined
    }
    return {
      contextTokens,
      totalTokens: measurement.totalTokens,
      nodes: nodes.size > 0 ? nodes : null,
      breakdown: contextBreakdown(session, state.sessionProjections),
      ...(contextWindow === undefined || contextWindow === 0 ? {} : { contextWindow })
    }
  } catch {
    return { contextTokens: heuristic, ...known }
  }
}

/**
 * The figure the model sees: the provider-reported input of the previous request (the next one carries
 * that plus whatever was appended since), falling back to `estimate` before the first report.
 */
export function measure(session, state) {
  const estimated = estimate(session, state)
  return state.surface.lastStepInput > 0 ? { ...estimated, contextTokens: state.surface.lastStepInput } : estimated
}

/** Adopt a measurement into the survey, so every later rendering reads one number. */
export function record(state, measurement) {
  state.survey.tokens = measurement.contextTokens
  state.survey.estimated = measurement.estimated === true
  if (measurement.nodes !== undefined) state.survey.nodes = measurement.nodes
  if (measurement.breakdown !== undefined) state.survey.breakdown = measurement.breakdown
  return state.survey.tokens
}

/** Fold the session's provider usage since the last scan. */
export function scanUsage(session, state) {
  const limit = Number(session.seq)
  for (let seq = state.surface.scannedSeq; seq < limit; seq += 1) {
    const event = session.eventAt(seq)
    if (event === undefined) continue
    if (event.type !== 'assistant/message') continue
    const usage = event.data.usage
    if (usage === undefined || usage === null) continue
    state.surface.lastStepInput =
      (usage.inputTokens ?? 0) + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
  }
  state.surface.scannedSeq = limit
}

/**
 * Build the commit path for one plugin instance.
 * @param options - resolved plugin options.
 * @param debug - diagnostic sink.
 * @param write - the mirror writer.
 * @param estimate - surface estimator; injected so the module owns no host service.
 * @returns `{ adopt }`.
 */
export function createCuration({ options, debug, write, estimate }) {
  /**
   * Commit a plan. `origin` is `'file'` when the model wrote the file and `'delegated'` when the plugin
   * generated the plan itself: a delegated plan the rules refuse must not set `surface.blocked`,
   * because that flag is what suppresses the model's own file edits until someone overwrites the file —
   * the model never wrote this one. A delegated plan is also indexed against the surface it was built
   * from (`knownSeqs` from that view) rather than against the version the model last read, which it
   * has not.
   */
  const adopt = async (session, state, raw, origin = 'file', folds = null) => {
    const delegated = origin === 'delegated'
    // A refusal returns a value: the delegated caller must be able to tell a rejected plan from an
    // applied one, and an omitted return reads as success.
    const refuse = reason => {
      debug(`adopt(${origin}): refused — ${reason}`)
      if (!delegated) state.surface.blocked = raw
      state.status.set(
        delegated
          ? `curate delegation rejected the plan: ${reason}`
          : origin === 'tool'
            ? `context edit not applied: ${reason}`
            : `context edit not applied: ${reason}. Your file is untouched; fix it and it applies on the next turn`
      )
      return { ok: false, rejected: reason }
    }
    let document
    try {
      document = JSON.parse(raw)
    } catch (error) {
      return refuse(`the file is not valid JSON (${error.message})`)
    }
    // Index against the surface as it is now, but only accept ids from the version the model read:
    // replay needs the current order, and a guessed id must never be applied.
    const view = buildItems(session, options.maxItemChars)
    // A tool call reads the same surface it just listed, so every seq in `view` is fair game; only a
    // file edit is restricted to the ids the model last saw written.
    const knownSeqs =
      delegated || origin === 'tool'
        ? new Set(view.map(item => item.seq))
        : new Set((state.surface.view ?? []).map(item => item.seq))
    const plan = planEdits({ view, document, knownSeqs })
    if (plan.reject !== undefined) {
      return refuse(plan.reject)
    }
    // The provider-reported input of the request that carried the pre-edit surface: the estimate
    // undercounts CJK conversation surfaces by ~40%, which made every `before -> after` pair look
    // smaller than the window it actually occupied.
    let before = state.surface.lastStepInput
    if (before <= 0) {
      const pre = estimate(session, state)
      before = pre.totalTokens ?? pre.contextTokens
    }
    let committed
    try {
      committed = commitPlan(session, plan)
    } catch (error) {
      return refuse(`the session refused a replacement (${error.message})`)
    }
    if (committed === 0) {
      debug(`adopt(${origin}): no change applied`)
      write(state, buildItems(session, options.maxItemChars))
      return { ok: false, rejected: 'the plan changed nothing' }
    }
    const items = buildItems(session, options.maxItemChars)
    state.status.count += 1
    // Any committed edit renumbers the table, so a renumbering guard left by an earlier `apply` no
    // longer describes this surface; the apply path records a fresh one after this call returns.
    clearFoldedTable(state)
    // A delegated edit rewrites the surface before the model sends this step, so the first one is
    // announced by name and ranges — otherwise its own context looks corrupted. Later folds stay
    // silent: the `replaces` items already record what was folded, and a survey line per fold would charge
    // every curating step for something the model never has to act on.
    const announce = delegated && state.status.announced !== true
    // The edited surface has not been sent yet, so there is no provider usage for it here. The tool
    // `apply` reply prices the post-edit request itself (below); a file edit and a delegated fold
    // leave `after` pending for the first usage report that describes the edited surface (see the
    // pre-step hook).
    state.status.awaitEdit({
      before,
      changes: committed,
      origin,
      folds,
      announce
    })
    state.survey.toolTokensBaseline = null
    // The recorded usage describes the request made *before* this edit, so it no longer matches the
    // surface. It is cleared here, but the same step's `scanUsage()` puts that pre-edit size back into
    // `lastStepInput`, which is why the baseline is not rebuilt from the next report unless
    // `baselineStale` tells it to skip that one.
    state.surface.lastStepInput = 0
    state.survey.baselineTokens = null
    state.survey.baselineStale = true
    // The assistant message that made this call is already logged with the *pre-edit* request size.
    // Mark it scanned now: a later scan would put that size back into `lastStepInput`, and the survey
    // would print `request=132k` beside a 3.7k surface, firing another curating step on a fold that
    // just landed. The first report after this point measures the edited surface.
    state.surface.scannedSeq = Math.max(state.surface.scannedSeq, session.seq)
    // `naggedAt` is deliberately NOT cleared: an edit that leaves the surface above the absolute
    // threshold must not bring the nag back on the very next step. The relative threshold re-arms by
    // itself through `baselineTokens`.
    if (delegated) {
      state.status.announced = true
      state.status.delegation = { outcome: 'applied', folds: Array.isArray(folds) ? folds : [] }
    }
    debug(
      `adopt(${origin}): ${committed} change(s), before ${before}${delegated ? `, folds ${foldBlocks(folds)}` : ''}`
    )
    // The `apply` reply is the only place the model reads this edit's outcome: the survey line does
    // not repeat it, so the `before -> after` pair has to be here. The edited surface has not been sent
    // yet, so `after` scales the provider anchor by the calibrated surface ratio: the harness heuristic
    // undercounts ASCII and left ~19k phantom tokens after a large CJK fold (27,801 reported against
    // 8,695 real). `before` carries the fixed system/tools cost, which the ratio leaves untouched.
    let after = null
    if (origin === 'tool') {
      const pre = surfaceTokens(view)
      const post = surfaceTokens(items)
      after =
        pre > 0 && Number.isFinite(post)
          ? Math.round(before * (post / pre))
          : (measurement => measurement.totalTokens ?? measurement.contextTokens)(estimate(session, state, items))
    }
    const text = delegated
      ? announce
        ? `curate delegation applied: ${committed} change${committed === 1 ? '' : 's'} folded into ${foldRanges(folds)}`
        : null
      : origin === 'tool'
        ? `context edit applied: ${committed} change${committed === 1 ? '' : 's'}, ${grouped(before)} -> ${grouped(after)} context tokens.`
        : `context edit applied: ${committed} change${committed === 1 ? '' : 's'}`
    // Fresh means this step's survey line carries the attribution. The size line still arrives later.
    state.status.set(text, delegated && announce)
    // No usage: `items` is the post-edit surface, the last usage measured the pre-edit one. The
    // measurement step below writes the pair once it exists.
    write(state, items, text)
    return { ok: true }
  }
  return { adopt }
}
