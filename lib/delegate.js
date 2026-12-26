/**
 * Delegated curation: the plugin runs the fold itself instead of asking the main model to edit the file.
 *
 * Two entry points share the `adopt()` commit seam:
 * - `curate` (automatic pre-step delegation) asks the configured `curateDelegation*` auxiliary model for
 *   a JSON fold plan from the terse block listing and commits it through `adopt()`.
 * - `curateFull` (the manual `/fhcxt-aux` slash command) runs the ordinary fhcxt flow on an auxiliary
 *   model: the plugin runs `fhcxt survey` itself, hands the survey table plus the full context to that
 *   model with the real `fhcxt` tool schema, and drives a tool-call loop until `fhcxt apply` commits.
 *
 * @module lib/delegate
 */
import { blocks, tailHint } from './blocks.js'
import { buildItems } from './surface.js'
import { renderSurveyLines } from './survey.js'
import { createFhcxtTool } from './tool.js'
import { foldBlocks, foldRanges } from './curation.js'
import { curationPrompt, foldsToItems, parseCurationPlan } from './prompt.js'
import { AUX_COMMAND_PURPOSE, CURATE_PURPOSE } from './options.js'

/** Bound on auxiliary tool rounds for `/fhcxt-aux` so a model that never commits cannot loop forever. */
const COMMAND_MAX_ROUNDS = 6

/** System slot for the `/fhcxt-aux` tool loop: summaries belong inside `apply` calls, never plain-text JSON. */
const COMMAND_SYSTEM = [
  'You are running fhcxt context compression for an agent whose prompt cache expired.',
  'Compress its history by calling the `fhcxt` tool with action "apply". A successful apply commits the fold immediately.',
  'Always put each summary inside its [fromBlock, toBlock, summary] entry of the `folds` argument — never output a bare JSON plan or prose summary as your answer.'
].join(' ')

/**
 * Build the delegated fold for one plugin instance.
 * @param options - resolved plugin options.
 * @param debug - diagnostic sink.
 * @param llmOf - reader for the host's llm service, or null when the composition has none.
 * @param auxiliaryOf - reader for the host's optional `auxiliaryModel` service.
 * @param adopt - the commit seam.
 * @returns `{ curate, curateFull }`.
 */
export function createDelegate({ options, debug, llmOf, auxiliaryOf = () => null, adopt }) {
  /**
   * Collect one streamed auxiliary response. `openStream` dispatches the request (either `llm.stream`
   * or a prepared call's `stream`); the collector reads both text and tool calls and treats a terminal
   * `finish` of `error`/`aborted` as a failure because the host's LlmRuntime turns adapter exceptions
   * into a finish chunk rather than throwing.
   */
  const runAuxiliary = async ({ openStream, base }, externalSignal) => {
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
    let deltaText = ''
    const ended = []
    const partialCalls = new Map()
    let finishReason
    try {
      // Shallow-copy `messages` when present: callers append later rounds to their own array, and a
      // request must keep pointing at the message snapshot it actually sent.
      const request = { ...base, signal: controller.signal }
      if (Array.isArray(request.messages)) request.messages = [...request.messages]
      for await (const chunk of openStream(request)) {
        if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') deltaText += chunk.text
        else if (chunk?.type === 'tool-call-delta') {
          const prev = partialCalls.get(chunk.index) ?? { id: chunk.id, name: '', arguments: '' }
          prev.id = chunk.id ?? prev.id
          if (chunk.name) prev.name = chunk.name
          prev.arguments += chunk.argumentsDelta ?? ''
          partialCalls.set(chunk.index, prev)
        } else if (chunk?.type === 'block-end' && chunk.block) {
          ended.push(chunk.block)
        } else if (chunk?.type === 'finish') {
          finishReason = chunk.reason
        }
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
    if (
      finishReason?.kind === 'error' ||
      (finishReason?.kind === 'aborted' && !timedOut && externalSignal?.aborted !== true)
    ) {
      const detail = finishReason.failure?.message ?? JSON.stringify(finishReason)
      debug(`delegate: finish ${finishReason.kind} after ${Date.now() - startedAt}ms — ${detail}`)
      return { rejected: `the auxiliary call failed (${detail})` }
    }
    if (timedOut || externalSignal?.aborted === true) {
      return {
        rejected: timedOut
          ? `the auxiliary call failed (timed out after ${options.curateDelegationTimeoutMs}ms)`
          : 'the auxiliary call failed (cancelled)'
      }
    }
    const content = ended.length > 0 ? ended : deltaText.length > 0 ? [{ type: 'text', text: deltaText }] : []
    const endedIds = new Set(content.filter(block => block.type === 'tool-call').map(block => block.id))
    for (const partial of partialCalls.values()) {
      if (!endedIds.has(partial.id)) content.push({ type: 'tool-call', ...partial })
    }
    const reply =
      content
        .filter(block => block.type === 'text')
        .map(block => block.text)
        .join('') || deltaText
    debug(
      `delegate: reply ${reply.length} chars, ${content.filter(block => block.type === 'tool-call').length} tool call(s) in ${Date.now() - startedAt}ms`
    )
    return { reply, content, toolCalls: content.filter(block => block.type === 'tool-call') }
  }

  /**
   * Resolve the model route for `/fhcxt-aux`. An explicit `modelSpec` must be `<provider>/<model>`
   * (split on the first `/`, so `magpie/group/hy4f` keeps `group/hy4f` as the model id). An empty spec
   * uses the host's shared `auxiliary-model` setting, falling back to `curateDelegation*` when that
   * service is not mounted.
   */
  const resolveCommandRoute = modelSpec => {
    const text = String(modelSpec ?? '').trim()
    if (text !== '') {
      const slash = text.indexOf('/')
      if (slash <= 0 || slash >= text.length - 1) {
        return {
          rejected: `invalid model "${text}": expected <provider>/<model> (for example magpie/group/hy4f), or no argument for the auxiliary-model default`
        }
      }
      return { route: { provider: text.slice(0, slash), model: text.slice(slash + 1) } }
    }
    const auxiliary = auxiliaryOf()
    const shared = auxiliary?.config?.model?.get?.()
    if (shared !== null && typeof shared === 'object' && shared.provider && shared.model) {
      return { route: { provider: shared.provider, model: shared.model }, label: 'auxiliary-model' }
    }
    if (
      shared === 'automatic' &&
      Array.isArray(auxiliary.config.candidates) &&
      auxiliary.config.candidates.length > 0
    ) {
      const candidate = auxiliary.config.candidates[0]
      return {
        route: { provider: candidate.provider, model: candidate.model },
        label: `auxiliary-model automatic candidate 0`
      }
    }
    if (
      typeof options.curateDelegationProvider === 'string' &&
      options.curateDelegationProvider.length > 0 &&
      typeof options.curateDelegationModel === 'string' &&
      options.curateDelegationModel.length > 0
    ) {
      return {
        route: { provider: options.curateDelegationProvider, model: options.curateDelegationModel },
        label: 'curateDelegation fallback'
      }
    }
    return {
      rejected:
        'no default auxiliary model is configured (auxiliary-model service missing or model is automatic with no candidates); pass <provider>/<model>'
    }
  }

  /** Bind one route to a stream opener via `llm.prepareCall` when available, else direct `llm.stream`. */
  const openStreamFor = async (llm, route, externalSignal) => {
    if (typeof llm.prepareCall !== 'function') {
      return {
        base: {
          provider: route.provider,
          model: route.model,
          maxTokens: options.curateDelegationMaxTokens,
          temperature: 0
        },
        openStream: request => llm.stream(request)
      }
    }
    try {
      const prepared = await llm.prepareCall(
        {
          provider: route.provider,
          model: route.model,
          maxTokens: options.curateDelegationMaxTokens
        },
        externalSignal
      )
      return {
        // `call.stream` requires call-config fields to match `call.config`, so spread call.config and
        // only overlay non-config request fields in `runAuxiliary`.
        base: { ...prepared.config },
        openStream: request => prepared.stream(request)
      }
    } catch (error) {
      return { rejected: `cannot prepare model ${route.provider}/${route.model} (${error?.message ?? error})` }
    }
  }

  /**
   * Run one automatic curation on the plugin's initiative: terse block listing -> JSON fold plan ->
   * validated and committed through `adopt()`. A rejection never blocks the context file.
   */
  const curate = async (session, state) => {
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
    const view = buildItems(session, options.maxItemChars)
    if (view.length === 0) return { rejected: 'the context is empty' }
    const prompt = curationPrompt(view, options)
    debug(
      `delegate: ${view.length} items in ${blocks(view).length} blocks, prompt ${prompt.length} chars, ${options.curateDelegationProvider}/${options.curateDelegationModel}`
    )
    const result = await runAuxiliary(
      {
        base: {
          provider: options.curateDelegationProvider,
          model: options.curateDelegationModel,
          purpose: CURATE_PURPOSE,
          sessionId: session.id,
          maxTokens: options.curateDelegationMaxTokens,
          temperature: 0,
          messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }]
        },
        openStream: request => llm.stream(request)
      },
      undefined
    )
    if (result.rejected !== undefined) return result
    const plan = parseCurationPlan(result.reply, view)
    debug(
      plan.reject === undefined
        ? `delegate: ${plan.folds.length} fold(s) ${foldBlocks(plan.folds)}; summaries ${plan.folds.map(fold => `${fold.summary.length}c`).join('/')}`
        : `delegate: unusable — ${plan.reject}; reply ${JSON.stringify(result.reply.slice(0, 600))}`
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
    if (applied === undefined || applied.ok !== true) {
      return { rejected: applied === undefined ? 'the plan was refused' : applied.rejected }
    }
    return { status: state.status.text }
  }

  /**
   * The manual `/fhcxt-aux [provider/model]` command: run the ordinary fhcxt loop on the chosen model.
   * Renders the survey table WITHOUT `deliverSurvey` (so the main session's `state.table` gate is never
   * armed by a table only the auxiliary model sees); the model gets that table, the full untruncated
   * context and the `fhcxt` tool schema. `apply` executes through the real tool (`APPLY_VOICE` partial
   * acceptance and `origin: 'tool'` silent next-step status). Stops on the first committed apply or
   * the moment the main agent leaves `idle`.
   */
  const curateFull = async (session, state, externalSignal, modelSpec = '', agent = null) => {
    state.status.delegation = null
    const llm = llmOf()
    if (llm === null || (typeof llm.stream !== 'function' && typeof llm.prepareCall !== 'function')) {
      return { rejected: 'this composition provides no llm service' }
    }
    const resolved = resolveCommandRoute(modelSpec)
    if (resolved.rejected !== undefined) return resolved
    const route = resolved.route

    const bound = await openStreamFor(llm, route, externalSignal)
    if (bound.rejected !== undefined) return bound

    // Build ONE snapshot AFTER route preparation (which may await network catalog work), so the survey
    // table's block numbers and the full-context block numbers cannot come from two different surfaces.
    const view = buildItems(session, 0)
    if (view.length === 0) return { rejected: 'the context is empty' }
    const table = blocks(view)
    const hint = tailHint(view, table)
    if (hint === '') return { rejected: 'survey found no foldable span on the current context' }
    const surveyRendered = renderSurveyLines({ view, table, state })

    const execAgent = { session }
    const tool = createFhcxtTool({ stateFor: () => state, adopt, options })
    // The loop never touches `state.table`; the only shared field a failed `apply` can leave dirty is a
    // fresh status line (`adopt` refusal). Restore whatever status existed before the loop instead of
    // clobbering state with null, and release nothing the main model owns.
    const priorStatus = { text: state.status.text, fresh: state.status.fresh }
    const fail = reason => {
      state.status.set(priorStatus.text, priorStatus.fresh)
      return { rejected: reason }
    }

    const fullContext = table
      .map(block => {
        const body = block.items
          .map(item => {
            const parts = []
            if (typeof item.text === 'string' && item.text.length > 0) parts.push(item.text)
            for (const call of item.toolCalls ?? []) {
              const args = typeof call.arguments === 'string' ? call.arguments : JSON.stringify(call.arguments)
              parts.push(`[tool call ${call.name} ${call.id}] ${args}`)
            }
            return `[${item.role}] ${parts.join('\n')}`
          })
          .join('\n')
        const marks = [
          block.authority !== undefined ? 'instructions' : '',
          block.user ? 'user' : '',
          block.survey ? 'survey' : '',
          block.folded ? 'summary' : ''
        ]
          .filter(Boolean)
          .join(' ')
        return `#${block.number}${marks ? ` (${marks})` : ''}\n${body}`
      })
      .join('\n\n')

    const targetLine = options.commandTargetTokens
      ? ` Aim for the remaining context to land around ${options.commandTargetTokens} tokens after your fold.`
      : ''
    const initialPrompt = [
      'Below is a fresh fhcxt survey table (with its hint:folds) and the FULL untruncated context of every block on that table.',
      `Compress the concluded history now by calling the fhcxt tool with action "apply". Paste the hint's block ranges (or your own legal ranges that never cross an instructions or user block, and keep every tool call with its results) and fill each "" with a compact conclusions-only summary (exact paths and commands relied on, what holds now, open work; no Next: line and no narration).${targetLine}`,
      'Send one apply call with all your folds. Do not answer with plain text or raw JSON — only tool calls commit anything.',
      '',
      'SURVEY:',
      surveyRendered,
      '',
      'FULL CONTEXT BY BLOCK:',
      fullContext
    ].join('\n')

    const schema = { name: tool.name, description: tool.description, parameters: tool.parameters }
    const modelSource = { kind: 'model', provider: route.provider, model: route.model }
    const messages = [{ role: 'user', content: [{ type: 'text', text: initialPrompt }] }]
    let lastRefusal = ''
    debug(`command: ${route.provider}/${route.model} (${resolved.label ?? 'explicit'}), ${view.length} items`)

    for (let round = 0; round < COMMAND_MAX_ROUNDS; round += 1) {
      if (agent?.status === 'running') return fail('agent started a turn while fhcxt-aux was running; fold stopped')
      const result = await runAuxiliary(
        {
          base: {
            ...bound.base,
            purpose: AUX_COMMAND_PURPOSE,
            sessionId: session.id,
            system: COMMAND_SYSTEM,
            tools: [schema],
            messages
          },
          openStream: bound.openStream
        },
        externalSignal
      )
      if (result.rejected !== undefined) return fail(result.rejected)
      const content =
        result.content.length > 0 ? result.content : [{ type: 'text', text: result.reply || '(empty reply)' }]
      messages.push({ role: 'assistant', source: modelSource, content })

      if (result.toolCalls.length === 0) {
        debug(`command: round ${round + 1} returned no tool call; nudging toward apply`)
        messages.push({
          role: 'user',
          content: [
            {
              type: 'text',
              text: 'Nothing was compressed because you called no tool. Call fhcxt with action "apply" and the folds array now.'
            }
          ]
        })
        continue
      }

      for (const call of result.toolCalls) {
        let args
        try {
          args = typeof call.arguments === 'string' ? JSON.parse(call.arguments) : call.arguments
        } catch (error) {
          messages.push(toolResultMessage(call.id, `invalid JSON arguments: ${error.message}`, true))
          continue
        }
        if (call.name !== 'fhcxt' || args === null || typeof args !== 'object') {
          messages.push(
            toolResultMessage(call.id, `unknown or invalid tool call ${String(call.name)}; use fhcxt`, true)
          )
          continue
        }
        if (args.action === 'apply' && agent?.status === 'running') {
          return fail('agent started a turn before fhcxt apply; fold aborted without touching the surface')
        }
        const out = await tool.execute(args, { agent: execAgent })
        if (out.action === 'apply' && out.ok === true) {
          // Keep everything before `Continue user's last request:`, with real line breaks: the chat
          // card only makes its body expandable when `text` contains '\n', and collapses whitespace
          // in the single-line summary otherwise.
          const body = String(out.rendered ?? '')
            .split("\nContinue user's last request:")[0]
            .trim()
          return {
            text: `fhcxt-aux committed by ${route.provider}/${route.model}\n${body}`
          }
        }
        if (out.action === 'apply') lastRefusal = String(out.rendered ?? '')
        messages.push(toolResultMessage(call.id, String(out.rendered ?? JSON.stringify(out)), out.ok === false))
      }
    }
    return fail(
      lastRefusal
        ? `fhcxt apply did not succeed within ${COMMAND_MAX_ROUNDS} rounds; last refusal: ${lastRefusal}`
        : `the auxiliary model never completed fhcxt apply within ${COMMAND_MAX_ROUNDS} rounds`
    )
  }
  return { curate, curateFull }
}

/** Tool-role message in the shape pi-ai's `toolResultOf` reads (`toolCallId` + text content). */
function toolResultMessage(callId, text, isError) {
  return {
    role: 'tool',
    toolCallId: callId,
    source: { kind: 'tool', callId },
    content: [{ type: 'text', text }],
    isError: isError === true
  }
}
