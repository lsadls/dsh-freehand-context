/**
 * Sizing: how big the surface is, in the unit the model is shown, and what the provider reported.
 *
 * Every number the survey line, the table, the growth trigger and the `apply` reply print comes out of
 * this module. The estimators were a menu callers composed themselves — the chars heuristic, the
 * calibrated model, the harness's per-seq prices, the provider anchor — and the order they were
 * combined in (price a view before measuring it, anchor an estimate to real usage) was the part that
 * could be wrong. That order lives here now: a caller asks for the size of a view, the pending size of
 * messages about to be admitted, or the `before -> after` pair of an edit, and does not pick an
 * estimator.
 *
 * @module lib/sizing
 */
import { contextBreakdown } from './surface.js'

/**
 * Rough token count for mixed CJK/ASCII text: ASCII runs at ~4 chars/token, CJK at ~1 char/token.
 *
 * Sizing by raw `length` undercounted a Chinese block by up to 4x, which reordered the `big:` list
 * and the delegated listing — a 10k-char English block costs ~2.5k tokens while a 10k-char Chinese one
 * costs 6–10k. `approxTokens()` must stay identical, or the block sizes the model
 * picks stop matching the ones the survey action printed. Only display and ordering use this; every
 * threshold is a real token count from the provider.
 */
export function approxTokens(text) {
  if (typeof text !== 'string' || text.length === 0) return 0
  let ascii = 0
  let wide = 0
  // Codepoints, not UTF-16 units: a surrogate pair must count once, the way Python's `for ch in text`
  // does on the other side of this pair of functions.
  for (const ch of text) {
    if (ch.charCodeAt(0) < 128) ascii += 1
    else wide += 1
  }
  return ascii / 4 + wide
}

/**
 * Tokens an item costs in the request, not only in this file. `textOf` keeps text blocks only, so a
 * `bash` call's command line — the bulk of many items here — never reached `item.text` and every
 * estimate built from it undercounted the surface by roughly 1.4x. The mirror stays text-only; only
 * sizing adds the arguments back.
 * @param item - surface item.
 * @returns estimated tokens, tool-call arguments included.
 */
export function itemTokens(item) {
  if (item === null || typeof item !== 'object') return 0
  let total = approxTokens(item.text ?? '')
  for (const call of Array.isArray(item.toolCalls) ? item.toolCalls : []) {
    total += approxTokens(typeof call?.name === 'string' ? call.name : '')
    const args = call?.arguments
    total += approxTokens(typeof args === 'string' ? args : JSON.stringify(args ?? ''))
  }
  return total
}

/** Calibrated provider tokens per ASCII character (fixed-effects fit over 150 sessions). */
const ASCII_WEIGHT = 0.28

/** Calibrated provider tokens per non-ASCII character; CJK is one token per character. */
const WIDE_WEIGHT = 1

/**
 * Calibrated size of a surface, in provider tokens: `0.28 × ASCII + 1 × non-ASCII` over every item's
 * text and tool-call arguments.
 *
 * The harness heuristic (`approxTokens`, 4 chars per ASCII token) undercounts English by ~30%, and an
 * additive model on it left a large fold looking ~19k tokens cheaper than it was: the `apply` reply
 * priced a Chinese-heavy surface at 27,801 when the provider's next request reported 8,695. This is a
 * model of the same quantity the provider reports, fitted per session step pair, so it is used as a
 * ratio (`after = before × surfaceTokens(post) / surfaceTokens(pre)`) against a real usage anchor
 * rather than as a price of its own: the fixed system/tools cost is in the anchor and cancels out.
 * @param items - surface items.
 * @returns calibrated tokens of the editable surface (no system or tools).
 */
export function surfaceTokens(items) {
  let ascii = 0
  let wide = 0
  const add = text => {
    for (const ch of text) {
      if (ch.charCodeAt(0) < 128) ascii += 1
      else wide += 1
    }
  }
  for (const item of Array.isArray(items) ? items : []) {
    if (typeof item?.text === 'string') add(item.text)
    for (const call of Array.isArray(item?.toolCalls) ? item.toolCalls : []) {
      if (typeof call?.name === 'string') add(call.name)
      const args = call?.arguments
      add(typeof args === 'string' ? args : JSON.stringify(args ?? ''))
    }
  }
  return ascii * ASCII_WEIGHT + wide * WIDE_WEIGHT
}

/**
 * Size of one item for every number the model reads: the harness's per-node price for that seq when
 * the session has been measured (`ctx.tokenMeter.measure().nodes`), else `itemTokens`. Only
 * projection nodes (images, files) carry a routed price; text nodes may be the harness's own
 * heuristic, so the node total is anchored to `context` rather than summed.
 */
export const tokensOf = item => (Number.isFinite(item?.tokens) ? item.tokens : itemTokens(item))

/** One item's price from the harness's per-seq nodes, falling back to `tokensOf` for unpriced seqs. */
export function pricedToken(item, survey) {
  const nodes = survey?.nodes
  const known = nodes instanceof Map ? nodes.get(item?.seq) : undefined
  return Number.isFinite(known) ? known : tokensOf(item)
}

/**
 * A copy of `items` with every measured price written into `.tokens`. The survey line prices its view
 * with it before measuring, so the shrinkable-surface count and the growth baseline read the harness's
 * per-seq prices instead of the chars heuristic.
 */
export function withPrices(items, survey) {
  return items.map(item => {
    const tokens = pricedToken(item, survey)
    return item?.tokens === tokens ? item : { ...item, tokens }
  })
}

/**
 * Tokens of the messages a step is about to admit, which the surface measurement does not carry yet:
 * the estimate the `context=` figure uses while the session has no provider usage.
 * @param chars - total text characters of the pending admitted messages.
 * @returns estimated tokens.
 */
export const pendingTokens = chars => Math.ceil(chars / 3.6)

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
  const heuristic = pendingTokens(items.reduce((total, item) => total + (item.text?.length ?? 0), 0))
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
  state.surface.scannedSeq = Math.max(state.surface.scannedSeq, limit)
}

/**
 * The `after` of an edit's `before -> after` pair: the provider anchor scaled by the calibrated
 * surface ratio, or null when the ratio cannot be formed and the caller must estimate instead.
 * @param before - provider-reported input of the request that carried the pre-edit surface.
 * @param pre - calibrated size of the pre-edit surface.
 * @param post - calibrated size of the post-edit surface.
 * @returns the scaled `after`, or null.
 */
export function anchoredSize(before, pre, post) {
  if (!(pre > 0) || !Number.isFinite(post)) return null
  return Math.round(before * (post / pre))
}
