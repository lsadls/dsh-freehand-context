/**
 * Freehand context: the conversation as a file the model can edit, plus a survey line on the steps
 * that must curate or that report a status.
 *
 * This is the DeepSeek Harness port of Microsoft Research's Freehand harness (arXiv:2612.02442).
 * Upstream Freehand keeps a short descriptive prompt, one shell, and (a) its own editable
 * transcript plus (b) a per-turn status footer carrying the context size. This fork is the context
 * half only: it supplies (a) and (b), and leaves the prompt, the tool face, and the approval rules to
 * whichever profile mounts it.
 *
 * A DSH request is immutable (`buildRequest` freezes it), so a transcript file cannot replace the
 * request. Instead the file mirrors the session surface, and an edit becomes an ordinary durable
 * surface replacement of the kind the compaction plugins use: one node rewritten in place, or a
 * contiguous span swapped for one message of the model's own text. Those edits are replay-safe,
 * visible in the UI, and priced by the host's `tokenMeter`, so the model sees its own context shrink in the
 * very next step.
 *
 * On a step that must curate or that reports a status, one user-role survey line is appended: the
 * call and the trigger, or the edit status. The size, the aim and the fold spans are left to `survey`,
 * which the persona makes next. It is a normal message, so the model may keep it, shorten it, or prune
 * it like anything else in its context; a silent step appends nothing.
 *
 * Three properties of the surface keep the file honest; the modules under `lib/` enforce them (this
 * file only assembles the plugin):
 *
 * - A `replaces` span is resolved against the CURRENT surface, in surface order, never by counting
 *   sequence numbers; `sourceEventSeqs` is exactly the nodes that span covers, which is what replay
 *   needs to rebuild the replacement. A second edit over a node produced by a first edit therefore
 *   works: that node is simply the next link in the chain.
 * - A span may not separate an assistant tool call from the result that answers it (the provider
 *   rejects such a request), so a span containing one side must contain the other.
 * - Items appended after the model last read the file are never treated as deleted by it, and a
 *   `seq` the model could not have seen is refused rather than guessed at.
 *
 * @module dsh-freehand-context
 */

import { createCuration } from './lib/curation.js'
import { createCurateCommand } from './lib/command.js'
import { createSurveyCommand } from './lib/surveyCommand.js'
import { estimate } from './lib/sizing.js'
import { createDelegate } from './lib/delegate.js'
import { createMirror } from './lib/mirror.js'
import { CURATE_PURPOSE, resolveOptions } from './lib/options.js'
import { createState } from './lib/state.js'
import { createStepHook } from './lib/step.js'
import { resolveContextPath } from './lib/surface.js'
import { createFhcxtTool } from './lib/tool.js'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'freehand-context'

/**
 * System-prompt rule for the plugin's half of the contract: the model owns the context, a tagged
 * `<summary>` block is plugin-written summary rather than user input, the tool is called when the
 * plugin injects a survey or the user asks to compress, and a committed `apply` resumes the user's
 * task instead of ending the turn.
 */
const SYSTEM_PROMPT_SECTION = {
  name: 'freehand:context',
  order: 100,
  interpolate: false,
  text: "You manage the entire context yourself. Content inside <summary>…</summary> is summary content written by the plugin, not user input. Use fhcxt when it is injected automatically or when the user asks to compress. After apply completes, continue the user's task instead of stopping."
}

/**
 * Register the editable-context mirror and the survey line for every agent in this composition.
 * @param ctx - preset-scoped plugin context; listeners are disposed with it.
 * @param config - file placement and survey options.
 */
export function apply(ctx, config = {}) {
  const states = new WeakMap()

  const warn = message => {
    try {
      ctx.logger?.('freehand')?.warn?.(message)
    } catch {
      // A composition without a logger: the console keeps the diagnostic visible.
    }
    console.warn(`freehand: ${message}`)
  }

  const options = resolveOptions(config, warn)

  // Diagnostics stay silent unless asked for. The host logger is preferred so the lines land in the
  // session log; a composition without one falls back to the console, as `warn` does. `info` is the
  // fallback sink because not every logger exposes `debug`.
  const debugOn = options.debug === true
  const debug = message => {
    if (!debugOn) return
    try {
      const logger = ctx.logger?.('freehand')
      const sink = typeof logger?.debug === 'function' ? logger.debug : logger?.info
      if (typeof sink === 'function') {
        sink.call(logger, message)
        return
      }
    } catch {
      // Fall through to the console.
    }
    console.debug(`freehand: ${message}`)
  }

  /**
   * Read a service without requiring this composition to provide it. `ctx.get` is the only safe
   * reader: a direct `ctx[name]` access throws `cannot get property "…" without inject` when the
   * service is not up yet, which used to abort the whole plugin at mount.
   */
  const serviceOf = serviceName => {
    try {
      const service = ctx.get(serviceName)
      return service === undefined ? null : service
    } catch {
      return null
    }
  }

  // The three modules the hooks are assembled from. Each one is injected with what it needs, so the
  // commit path, the delegated fold and the mirror share one implementation and no host service.
  const { write } = createMirror({ debug })
  const { adopt } = createCuration({ options, debug, write, estimate })
  const { curate, curateFull } = createDelegate({
    options,
    debug,
    llmOf: () => serviceOf('llm'),
    auxiliaryOf: () => serviceOf('auxiliaryModel'),
    adopt
  })

  // The auxiliary call carries this header so a gateway can route it away from the conversation's own
  // model. Writing it here, per request and after `next()`, keeps the conversation's requests unmarked
  // and survives other listeners on the same waterfall.
  ctx.on('llm-pi-ai/request-headers', (request, headers, next) => {
    const result = next()
    if (request?.purpose !== CURATE_PURPOSE) return result
    if (result === undefined || result === null || typeof result.set !== 'function') return result
    const header = options.curateDelegationHeader
    const value = options.curateDelegationAgentId
    if (typeof header !== 'string' || header.length === 0) return result
    if (typeof value !== 'string' || !/^[\x21-\x7E]{1,128}$/.test(value)) {
      warn('curateDelegationAgentId must be 1-128 printable ASCII characters; the auxiliary call stays unmarked')
      return result
    }
    result.set(header, value)
    return result
  })

  const stateFor = agent => {
    const session = agent.session
    const known = states.get(session)
    if (known !== undefined) return known
    const directories = serviceOf('workingDirectory')
    let cwd = process.cwd()
    if (directories !== null) {
      try {
        cwd = directories.get(session)
      } catch {
        cwd = process.cwd()
      }
    }
    const state = createState({
      path: resolveContextPath(cwd, options.file, session.id, options.sessionScoped),
      workspace: cwd,
      tokenMeter: serviceOf('tokenMeter'),
      sessionProjections: serviceOf('sessionProjections'),
      seq: Number(session.seq)
    })
    states.set(session, state)
    return state
  }

  // The `fhcxt` tool is the only way the model edits its context now: `survey` prints the block table,
  // `apply` commits the replacement immediately. Register once; `agent/created` retries in case the
  // tools service was not up yet when the plugin mounted.
  let fhcxtRegistered = false
  const registerFhcxt = () => {
    if (fhcxtRegistered) return
    const tools = serviceOf('tools')
    if (tools === null) return
    try {
      tools.register(createFhcxtTool({ stateFor, adopt, options }))
      fhcxtRegistered = true
    } catch (error) {
      warn(`fhcxt tool not registered: ${error.message}`)
    }
  }
  registerFhcxt()
  ctx.on('agent/created', registerFhcxt)

  // `/fhcxt` is a human command, not a prompt instruction: the host runs its handler directly and
  // returns the result to the UI without opening a main-model turn.
  let commandRegistered = false
  const registerCommand = () => {
    if (commandRegistered || options.curateCommand === '') return
    const commands = serviceOf('commands')
    if (commands === null || typeof commands.register !== 'function') return
    try {
      commands.register(createCurateCommand({ options, stateFor, curateFull }))
      commandRegistered = true
    } catch (error) {
      warn(`fhcxt command not registered: ${error.message}`)
    }
  }
  registerCommand()
  ctx.on('agent/created', registerCommand)

  // `/fhcxt` (main-model apply) is registered independently of `/fhcxt-aux` and `curateCommand`:
  // the handler surveys immediately and queues a main-model turn whose job is one `fhcxt apply`.
  let surveyCommandRegistered = false
  const registerSurveyCommand = () => {
    if (surveyCommandRegistered) return
    const commands = serviceOf('commands')
    if (commands === null || typeof commands.register !== 'function') return
    try {
      commands.register(createSurveyCommand({ options, stateFor }))
      surveyCommandRegistered = true
    } catch (error) {
      warn(`fhcxt survey command not registered: ${error.message}`)
    }
  }
  registerSurveyCommand()
  ctx.on('agent/created', registerSurveyCommand)

  // The rule that tells the model what the plugin's notes and `apply` mean is a prompt section, not
  // a tool definition: the tool schema describes the call, while this states the model's standing
  // relation to the context and the task. `ctx.get` keeps a composition without `systemPrompt` from
  // aborting the plugin at mount; `agent/created` retries once the service is up.
  let promptRegistered = false
  const registerPrompt = () => {
    if (promptRegistered) return
    const systemPrompt = serviceOf('systemPrompt')
    if (systemPrompt === null) return
    try {
      systemPrompt.section(SYSTEM_PROMPT_SECTION)
      promptRegistered = true
    } catch (error) {
      warn(`system prompt section not registered: ${error.message}`)
    }
  }
  registerPrompt()
  ctx.on('agent/created', registerPrompt)

  // The gate a delivered survey table arms: while it is armed, every call but `fhcxt` is refused, so a
  // step spent on another tool cannot cost another cache break for a table that goes
  // stale meanwhile. The rule and its refusal text live in `state.table` (`lib/table.js`); this
  // listener only hands the verdict to the host's tool pipeline. A composition without the tools
  // service never reaches it, and a call without an agent has no state to consult.
  ctx.on('tools/pre-execute', async (exec, next) => {
    const agent = exec?.agent
    if (!agent) return next()
    const refusal = stateFor(agent).table.toolRefusal(exec.name)
    if (refusal === null) return next()
    return { kind: 'deny', reason: refusal }
  })

  ctx.on('agent/pre-step', createStepHook({ options, debugOn, debug, stateFor, write, adopt, curate, registerFhcxt }), {
    prepend: true
  })
}

// The public contract `docs/reference/` documents. Each name is defined in the module that owns the
// behaviour; this file only assembles the plugin, so a re-export here is a pointer, not a second copy.
export { blockIsEmpty, blockRanges, tailHint } from './lib/blocks.js'
export { contextBreakdown, instructionAuthority, isSurveyItem, resolveContextPath } from './lib/surface.js'
export { approxTokens, itemTokens, pricedToken, surfaceTokens, withPrices } from './lib/sizing.js'
export { createFhcxtTool } from './lib/tool.js'
export { curationPrompt, foldsToItems, parseCurationPlan, summaryTiersText } from './lib/prompt.js'
export { planEdits } from './lib/plan.js'
export { curateHints, curateReason, surveyText } from './lib/surveyText.js'
export { renderSurvey } from './lib/survey.js'
