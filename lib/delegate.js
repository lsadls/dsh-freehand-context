/**
 * Delegated curation: the plugin runs the fold itself instead of asking the model to edit the file.
 *
 * One auxiliary model call proposes fold ranges; the plan crosses the same `adopt()` seam a file edit
 * does, so the rules cannot differ between them. A rejection never blocks the context file — the step's
 * reminder line says why, and the file the model sees is still the one it wrote.
 *
 * @module lib/delegate
 */
import { blockRanges } from './blocks.js'
import { buildItems } from './surface.js'
import { foldBlocks } from './curation.js'
import { curationPrompt, foldsToItems, parseCurationPlan } from './prompt.js'
import { CURATE_PURPOSE } from './options.js'

/**
 * Build the delegated fold for one plugin instance.
 * @param options - resolved plugin options.
 * @param debug - diagnostic sink.
 * @param llmOf - reader for the host's llm service, or null when the composition has none.
 * @param adopt - the commit seam.
 * @returns `{ curate }`.
 */
export function createDelegate({ options, debug, llmOf, adopt }) {
  /**
   * Run one curation on the plugin's own initiative: ask the auxiliary model which ranges to fold,
   * validate the answer with the same rules a hand-written file obeys, and commit it through
   * `adopt()`. A rejection never blocks the context file — the step's reminder line simply says why — because
   * the file the model sees is still the one it wrote.
   */
  const curate = async (session, state) => {
    // Reset before asking: the reminder reads this field twice per step (before and after the fold), so a
    // stale outcome from an earlier step must never be mistaken for this one's.
    state.status.delegation = null
    const llm = llmOf()
    if (llm === null || typeof llm.stream !== 'function')
      return { rejected: 'this composition provides no llm service' }
    if (
      typeof options.curateDelegationProvider !== 'string' ||
      options.curateDelegationProvider.length === 0 ||
      typeof options.curateDelegationModel !== 'string' ||
      options.curateDelegationModel.length === 0
    ) {
      return { rejected: 'curateDelegationProvider and curateDelegationModel are not configured' }
    }
    // Build fresh, never reuse `state.view`: that field is the snapshot taken when the mirror was last
    // written, and the surface grows between writes (tool results this step, the previous reply). A
    // plan whose block numbers were resolved against a stale view names a different span once
    // `adopt()` rebuilds the view, which is how a fold came back as "covers the tool result but not the
    // assistant that called it".
    const view = buildItems(session, options.maxItemChars)
    if (view.length === 0) return { rejected: 'the context is empty' }
    // One block table for the listing and for the parse: the model answers in the numbers it read, and
    // resolving them against a differently numbered table is how a plan folds the wrong span.
    const ranges = blockRanges(view)
    const prompt = curationPrompt(view, options, ranges)
    debug(
      `delegate: ${view.length} items in ${ranges.length} blocks, prompt ${prompt.length} chars, ${options.curateDelegationProvider}/${options.curateDelegationModel}`
    )
    const startedAt = Date.now()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), options.curateDelegationTimeoutMs)
    let reply = ''
    try {
      for await (const chunk of llm.stream({
        provider: options.curateDelegationProvider,
        model: options.curateDelegationModel,
        purpose: CURATE_PURPOSE,
        sessionId: session.id,
        maxTokens: options.curateDelegationMaxTokens,
        temperature: 0,
        signal: controller.signal,
        messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }]
      })) {
        if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') reply += chunk.text
      }
    } catch (error) {
      // The controller is aborted only by the timeout above, so `aborted` names the timeout exactly:
      // "the auxiliary call failed (This operation was aborted)" does not say whether the plan was
      // slow or the route was broken, and the two need different fixes.
      const why = controller.signal.aborted
        ? `timed out after ${options.curateDelegationTimeoutMs}ms`
        : `${error?.message ?? error}`
      debug(`delegate: call failed after ${Date.now() - startedAt}ms — ${why}`)
      return { rejected: `the auxiliary call failed (${why})` }
    } finally {
      clearTimeout(timer)
    }
    debug(`delegate: reply ${reply.length} chars in ${Date.now() - startedAt}ms`)
    const plan = parseCurationPlan(reply, view, ranges)
    // A refused plan is only diagnosable with the ranges the model actually proposed, and an applied
    // one with the block numbers it chose: `foldRanges` prints seq endpoints, which no one can check
    // against the survey table without re-reading the file.
    debug(
      plan.reject === undefined
        ? `delegate: ${plan.folds.length} fold(s) ${foldBlocks(plan.folds)}; summaries ${plan.folds.map(fold => `${fold.summary.length}c`).join('/')}`
        : `delegate: unusable — ${plan.reject}; reply ${JSON.stringify(reply.slice(0, 600))}`
    )
    if (plan.reject !== undefined) return { rejected: plan.reject }
    if (plan.folds.length === 0) return { rejected: 'the auxiliary model found nothing to fold' }
    const applied = await adopt(
      session,
      state,
      JSON.stringify({ items: foldsToItems(view, plan.folds) }),
      'delegated',
      plan.folds
    )
    // `adopt` only omits `ok` when it refused the plan. Returning `{ status }` unconditionally made a
    // refused plan look applied: `lastDelegation` stayed null, the reminder took its `reuse` branch, and
    // the reminder line claimed `the plugin folds this step itself` for a fold that never happened.
    if (applied === undefined || applied.ok !== true) {
      return { rejected: applied === undefined ? 'the plan was refused' : applied.rejected }
    }
    return { status: state.status.text }
  }
  return { curate }
}
