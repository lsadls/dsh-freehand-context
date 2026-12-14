/**
 * The meter: the one notice line a step carries.
 *
 * `curateReason` decides whether the thresholds fire and what size a fold should aim at;
 * `curateHints` says how much of the surface is still foldable; `meterText` joins them with the
 * fold shape and the fresh status line, or returns null so a silent step appends nothing.
 *
 * @module lib/meter
 */
import { NOTICE_HEAD, grouped, isMeterItem, short, signedShort, tailHint, tokensOf, withPrices } from './surface.js'

/** Status texts that report a refused edit: the only ones worth announcing once, not per step. */
export const REFUSAL_STATUS = /^(?:context edit not applied|curate delegation rejected the plan): /

/**
 * Decide which triggers fire this step and what size a fold should aim at.
 *
 * The persona states the curation thresholds, but a rule stated once in the system prompt is lost
 * after enough turns: the model has to remember the rule *and* do the subtraction before it reacts.
 * Computing the verdict here makes the trigger a per-step signal at the end of the surface, which is
 * the only place attention reliably reaches.
 *
 * @param contextTokens - size of this request, in tokens.
 * @param baselineTokens - size measured at the last curation (or the first request); null before that.
 * @param curate - `{ contextTokens, sinceEdit, repeatSteps, aimRatio }`; 0 disables a trigger.
 * @param naggedAt - context size when the absolute threshold last fired; null when it never has.
 * @param naggedStep - meter-step count when the absolute threshold last fired.
 * @param step - current meter-step count, for the `repeatSteps` fallback.
 * @returns `{ reasons, atHit, aim }`: what the model must do, whether the absolute threshold fired, and the target size.
 */
export function curateReason({
  contextTokens,
  baselineTokens,
  curate,
  naggedAt = null,
  naggedStep = null,
  step = null
}) {
  const reasons = []
  const at = Number(curate?.contextTokens ?? 0)
  const since = Number(curate?.sinceEdit ?? 0)
  const repeat = Number(curate?.repeatSteps ?? 0)
  // The absolute threshold stays quiet after it fires until either the surface has grown by the same
  // gap the relative threshold asks for, or `repeatSteps` steps have passed. Growth-only silence turned
  // a single ignored nag into permanent silence: a surface that just stops growing never speaks again.
  // The step fallback keeps the nag alive without printing it on every single step.
  const gap = since > 0 ? since : Math.max(1, Math.round(at * 0.2))
  const grew = naggedAt === null || contextTokens - naggedAt >= gap
  const overdue = repeat > 0 && naggedStep !== null && step !== null && step - naggedStep >= repeat
  const atHit = at > 0 && contextTokens >= at && (grew || overdue)
  // The two reasons ask for different work, so the meter must not blur them: over budget means the
  // surface as a whole is too big, growth means the recent additions are the problem and evidence still
  // in use must survive the edit. When both fire, `aim` follows the absolute line (a fraction of the
  // surface), not the baseline: a surface that is over the line is over it whatever the growth says,
  // and the persona therefore no longer promises "growth only wins when both appear".
  if (atHit) reasons.push(`over budget: ${grouped(contextTokens)}`)
  if (since > 0 && baselineTokens !== null && contextTokens - baselineTokens >= since) {
    reasons.push(`growth only: ${signedShort(contextTokens - baselineTokens)}`)
  }
  // The target, not just the trigger. A model that only has to get under the line folds until the line
  // is behind it and stops — a 130k surface told ">= 100k" came back at 100k, which is the same problem
  // one step later. So the aim is a fraction of the *current* surface, not a fraction of the line: a
  // summary fold keeps what the model needs, and one deep fold costs one cache break where two shallow
  // ones cost two. It is still capped at half the line, so a surface barely over a low trigger is not
  // asked to reach a size it cannot. A growth-only firing aims at undoing the growth instead, because
  // there the evidence still in use is what must survive.
  const ratio = Number(curate?.aimRatio ?? 0)
  const raw = atHit
    ? Math.max(1, Math.min(Math.round(contextTokens * (ratio > 0 ? ratio : 0.5)), Math.round(at * 0.5)))
    : since > 0 && baselineTokens !== null
      ? Math.max(0, Math.round(baselineTokens))
      : null
  const aim = raw
  return { reasons, atHit, aim }
}

/**
 * How much of the surface an edit can still remove. The notice prints none of it: the size and the
 * block ranking live in the `fhcxt` survey action the persona makes the next step, so repeating them
 * here charged every curating step for a copy of a table one call away. What the meter keeps is the
 * gate (`counted`, so a surface with nothing to fold stays silent) and `toolTokens`, which sets the
 * baseline the growth trigger is measured against.
 * @param items - surface items, as written to the editable mirror.
 * @returns `{ counted, tokens, toolTokens }`, all zero when there is nothing to size.
 */
export function curateHints(items) {
  if (!Array.isArray(items) || items.length === 0) return { counted: 0, tokens: 0, toolTokens: 0 }
  let activeTokens = 0
  let counted = 0
  let toolTokens = 0
  for (const item of items) {
    // Counted the same way the survey action does: meter lines and already-folded spans are not part of
    // the surface that an edit can still shrink.
    if (isMeterItem(item)) continue
    if (item.replaces !== undefined && item.replaces !== null) continue
    counted += 1
    activeTokens += tokensOf(item)
    // Raw tool output is the only part of a grown surface an edit can still remove in bulk; user
    // questions and conclusions have to survive. Reporting how much of it arrived since the last edit
    // is what makes `growth only:` actionable before a survey reveals that most of the growth is not
    // foldable at all.
    if (item.role === 'tool') toolTokens += tokensOf(item)
  }
  // The per-role split, the biggest items and the block map stay in the survey table, which the
  // persona makes the next step anyway — repeating them here charged every curating step.
  return { counted, tokens: activeTokens, toolTokens }
}

/** What the plugin did about a reminder it issued, so the model never folds the same step twice. */
function delegatedNote(status) {
  const last = status.delegation
  if (last !== null && last?.outcome === 'applied') return 'delegated: folded in the background, the rest is yours'
  if (last !== null && last?.outcome === 'failed') return 'delegated: the background fold failed, do it yourself'
  return 'delegated: the plugin folds this step itself'
}

/**
 * The notice line for this step: trigger + aim + fold shape, and/or the fresh status line; `null`
 * when there is nothing to say.
 *
 * It reads `state.meter` and `state.status` and nothing else — the surface enters only through the
 * items already written to the mirror, which is what the fold shape is computed from.
 * @param state - session state.
 * @param options - resolved plugin options.
 * @param reuse - second rendering of the same step, after a delegated fold.
 * @returns the notice text, or null.
 */
export function meterText({ state, options, reuse = false }) {
  const { meter, status, surface } = state
  const measured = meter.tokens ?? { contextTokens: 0 }
  // A turn-local `step` restarts at 1 every turn, so the retry fallback counts meter lines instead.
  // One step may render the line twice (probe, then again after delegation); only the first rendering
  // advances the counter, or `curateRepeatSteps` would fire in half as many steps.
  if (!reuse) meter.steps += 1
  const curate = {
    contextTokens: options.curateAtContext,
    sinceEdit: options.curateSinceEdit,
    repeatSteps: options.curateRepeatSteps,
    aimRatio: options.curateAimRatio
  }
  // The second rendering after a successful fold must judge the *new* size: reusing the probe's
  // verdict would print the reminder for a surface the fold just brought under the line, and the
  // model would spend a step folding again. The nag point stays where the probe put it, so the
  // recomputed verdict cannot re-arm the repeat-step timer.
  const refold = reuse && status.delegation?.outcome === 'applied'
  const verdict =
    reuse && !refold
      ? (meter.verdict ?? { reasons: [], atHit: false })
      : measured.estimated === true
        ? { reasons: [], atHit: false }
        : curateReason({
            contextTokens: measured.contextTokens,
            baselineTokens: meter.baselineTokens,
            curate,
            naggedAt: meter.naggedAt,
            naggedStep: meter.naggedStep,
            step: meter.steps
          })
  // Decide once per step: the second rendering only refreshes attribution and status, and must not
  // rewrite the nag point from the probe that the delegation path discards.
  if (!reuse) {
    meter.verdict = verdict
    if (verdict.atHit) {
      meter.naggedAt = measured.contextTokens
      meter.naggedStep = meter.steps
    }
  }
  // Measured on every step, not only on a firing one: an edit leaves the baseline null, and the same
  // step's `write()` has already put the edited surface into `surface.view`, so the zero point is
  // adopted here — right after the edit — and the next `tool +Nk` counts only what grew since.
  // The meter's own price per message, so every figure below is in the provider's unit rather than in
  // `approxTokens`'s. The items are rebuilt on every write, so annotating them is safe and cheap.
  if (Array.isArray(surface.view)) surface.view = withPrices(surface.view, meter)
  const hints = curateHints(surface.view ?? [])
  if (hints.counted > 0 && meter.toolTokensBaseline === null) meter.toolTokensBaseline = hints.toolTokens
  // Silence is the common case: the thresholds are computed here and the identity of the context file
  // is only needed on the step that acts on it, so a step with nothing to say appends no notice at
  // all. The model reads this line as the only signal that curation is due.
  const lines = []
  if (verdict.reasons.length > 0) {
    const aim = verdict.aim === null || verdict.aim === undefined ? '' : `; aim: ${short(verdict.aim)}`
    // This message is a user turn, so it is written as one: an instruction to call a named tool is
    // obeyed, while a "reminder" or a status line is read as housekeeping and ignored. The mount site
    // supplies the prompt, so this is also the only place a profile without a context-management
    // section learns that `fhcxt` exists.
    const parts = [NOTICE_HEAD]
    parts.push(`${verdict.reasons.join('; ')}${aim}`)
    // One call, not one per fold: every apply commits and renumbers the table, so a second call in the
    // same step resolves its numbers against a table its own first call already shortened.
    parts.push('send every fold in one apply call')
    if (options.curateDelegation === true) parts.push(delegatedNote(status))
    if (hints.counted > 0) {
      // The fold shape is the only part of this line the survey cannot reproduce: it prints block
      // sizes but never the cache break, and cache is matched by prefix, so a fold that stops short
      // re-sends everything below it. The surface size and the block ranking used to sit here too and
      // only repeated the survey table the model is about to read.
      const shape = tailHint(surface.view ?? [])
      if (shape.length > 0) parts.push(shape)
    }
    lines.push(parts.join(' | '))
  }
  // The dedup rule lives on `status`: a refusal the model has already read is announced once, not
  // every step, and `write()` clears the memo so a refusal after a real change speaks again.
  const statusLine = status.line()
  if (statusLine !== null) lines.push(statusLine)
  return lines.length === 0 ? null : lines.join('\n')
}
