/**
 * Delegated curation: the plugin runs the fold itself instead of asking the model to edit the file.
 *
 * One auxiliary model call proposes fold ranges; the plan crosses the same `adopt()` seam a file edit
 * does, so the rules cannot differ between them. A rejection never blocks the context file — the step's
 * survey line says why, and the file the model sees is still the one it wrote.
 *
 * @module lib/delegate
 */
import { blocks } from './blocks.js'
import { buildItems } from './surface.js'
import { surfaceTokens } from './sizing.js'
import { foldBlocks, foldRanges } from './curation.js'
import { curationPrompt, foldsToItems, parseCurationPlan } from './prompt.js'
import { CURATE_PURPOSE } from './options.js'

/**
 * Build the delegated fold for one plugin instance.
 * @param options - resolved plugin options.
 * @param debug - diagnostic sink.
 * @param llmOf - reader for the host's llm service, or null when the composition has none.
 * @param adopt - the commit seam.
 * @returns `{ curate, curateFull }`.
 */
export function createDelegate({ options, debug, llmOf, adopt }) {
  /**
   * Send one prompt to the configured auxiliary model and collect its text reply. Shared by the
   * automatic step delegation and the manual slash command so route, timeout and header behaviour
   * cannot drift between them.
   */
  const runAuxiliary = async (prompt, sessionId, externalSignal) => {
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
    const startedAt = Date.now()
    const controller = new AbortController()
    let timedOut = false
    const onExternalAbort = () => controller.abort()
    if (externalSignal) {
      if (externalSignal.aborted) controller.abort()
      else externalSignal.addEventListener('abort', onExternalAbort, { once: true })
    }
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, options.curateDelegationTimeoutMs)
    let reply = ''
    try {
      for await (const chunk of llm.stream({
        provider: options.curateDelegationProvider,
        model: options.curateDelegationModel,
        purpose: CURATE_PURPOSE,
        sessionId,
        maxTokens: options.curateDelegationMaxTokens,
        temperature: 0,
        signal: controller.signal,
        messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }]
      })) {
        if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') reply += chunk.text
      }
    } catch (error) {
      const why = timedOut
        ? `timed out after ${options.curateDelegationTimeoutMs}ms`
        : controller.signal.aborted
          ? 'cancelled'
          : `${error?.message ?? error}`
      debug(`delegate: call failed after ${Date.now() - startedAt}ms — ${why}`)
      return { rejected: `the auxiliary call failed (${why})` }
    } finally {
      clearTimeout(timer)
      externalSignal?.removeEventListener?.('abort', onExternalAbort)
    }
    debug(`delegate: reply ${reply.length} chars in ${Date.now() - startedAt}ms`)
    return { reply }
  }

  /** Commit a parsed plan through the one fold seam; returns the adopt result. */
  const commitPlanFor = async (session, state, view, folds) => {
    const applied = await adopt(
      session,
      state,
      JSON.stringify({ items: foldsToItems(view, folds) }),
      'delegated',
      folds
    )
    if (applied === undefined || applied.ok !== true) {
      return { rejected: applied === undefined ? 'the plan was refused' : applied.rejected }
    }
    return { ok: true }
  }

  /**
   * Run one curation on the plugin's own initiative: ask the auxiliary model which ranges to fold
   * from the terse block listing, validate the answer with the same rules a hand-written file obeys,
   * and commit it through `adopt()`.
   */
  const curate = async (session, state) => {
    state.status.delegation = null
    // Build fresh, never reuse `state.view`: that field is the snapshot taken when the mirror was last
    // written, and the surface grows between writes (tool results this step, the previous reply).
    const view = buildItems(session, options.maxItemChars)
    if (view.length === 0) return { rejected: 'the context is empty' }
    const prompt = curationPrompt(view, options)
    debug(
      `delegate: ${view.length} items in ${blocks(view).length} blocks, prompt ${prompt.length} chars, ${options.curateDelegationProvider}/${options.curateDelegationModel}`
    )
    const result = await runAuxiliary(prompt, session.id)
    if (result.rejected !== undefined) return result
    const plan = parseCurationPlan(result.reply, view)
    debug(
      plan.reject === undefined
        ? `delegate: ${plan.folds.length} fold(s) ${foldBlocks(plan.folds)}; summaries ${plan.folds.map(fold => `${fold.summary.length}c`).join('/')}`
        : `delegate: unusable — ${plan.reject}; reply ${JSON.stringify(result.reply.slice(0, 600))}`
    )
    if (plan.reject !== undefined) return { rejected: plan.reject }
    if (plan.folds.length === 0) return { rejected: 'the auxiliary model found nothing to fold' }
    const committed = await commitPlanFor(session, state, view, plan.folds)
    if (committed.rejected !== undefined) return committed
    return { status: state.status.text }
  }

  /**
   * Run the manual `/fhcxt` compression: the auxiliary model reads the FULL untruncated context
   * (never `maxItemChars`-clipped, never just previews) and returns fhcxt fold ranges, which commit
   * through the same `adopt()` path. Runs with no main-model turn at all.
   */
  const curateFull = async (session, state, externalSignal) => {
    state.status.delegation = null
    const view = buildItems(session, 0)
    if (view.length === 0) return { rejected: 'the context is empty' }
    const beforeTokens = surfaceTokens(view)
    const prompt = curationPrompt(view, options, {
      fullText: true,
      targetTokens: options.commandTargetTokens
    })
    debug(
      `command: ${view.length} items in ${blocks(view).length} blocks, full prompt ${prompt.length} chars, ${options.curateDelegationProvider}/${options.curateDelegationModel}`
    )
    const result = await runAuxiliary(prompt, session.id, externalSignal)
    if (result.rejected !== undefined) return result
    const plan = parseCurationPlan(result.reply, view)
    debug(
      plan.reject === undefined
        ? `command: ${plan.folds.length} fold(s) ${foldBlocks(plan.folds)}; summaries ${plan.folds.map(fold => `${fold.summary.length}c`).join('/')}`
        : `command: unusable — ${plan.reject}; reply ${JSON.stringify(result.reply.slice(0, 600))}`
    )
    if (plan.reject !== undefined) return { rejected: plan.reject }
    if (plan.folds.length === 0) return { rejected: 'the auxiliary model found nothing to fold' }
    const committed = await commitPlanFor(session, state, view, plan.folds)
    if (committed.rejected !== undefined) return committed
    // The surface was renumbered outside `fhcxt apply`: neither a pending survey gate nor a stale-table
    // refusal from an earlier table describes it any more.
    state.table.delivered(false)
    const afterTokens = surfaceTokens(buildItems(session, 0))
    return {
      text: `fhcxt compressed ${plan.folds.length} range(s) (${foldRanges(plan.folds)}): ~${beforeTokens} -> ~${afterTokens} context tokens. The next message sends only the compressed surface.`
    }
  }
  return { curate, curateFull }
}
