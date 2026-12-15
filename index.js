/**
 * Freehand context: the conversation as a file the model can edit, plus a reminder line on the steps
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
 * On a step that must curate or that reports a status, one user-role reminder line is appended: the
 * call and the trigger, or the edit status. The size, the aim and the fold spans are left to `survey`,
 * which the persona makes next. It is a normal message, so the model may keep it, shorten it, or prune
 * it like anything else in its context; a silent step appends nothing.
 *
 * Three properties of the surface keep the file honest, and this module enforces them:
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

import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createCuration, estimate, foldRanges, measure, record, scanUsage } from './lib/curation.js'
import { createDelegate } from './lib/delegate.js'
import { reminderText } from './lib/reminder.js'
import { createMirror } from './lib/mirror.js'
import { CURATE_PURPOSE, DEFAULTS, resolveOptions } from './lib/options.js'
import { clipRecall, foldIndex, renderRecallItem } from './lib/recall.js'
import { createState } from './lib/state.js'
import {
  REMINDER_OPEN,
  blockRanges,
  buildItems,
  grouped,
  instructionAuthority,
  isUserUtterance,
  itemOf,
  pricedToken,
  resolveContextPath,
  short
} from './lib/surface.js'
import { foldsToItems } from './lib/prompt.js'
import { renderSurvey } from './lib/survey.js'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'freehand-context'

/** Human/agent-facing description: the two actions share one tool, so each section names its own. */
const FHCXT_DESCRIPTION = [
  'Context compression is entirely your responsibility. Called for by the `use fhcxt to compress now` line the plugin injects in a `<fhcxt-reminder>` block: fold the blocks you have concluded.',
  'survey prints the block table: `#n firstSeq-lastSeq tok preview`, ` reminder` = re-injected reminder line, `context=`/`aim=` = the size the trigger fired at and the target, and the `hint:` fold spans as its last line.',
  'apply folds block runs into notes, committed immediately: the `hint:` line `survey` prints names the fold ranges. Refusal: `context edit not applied: <reason>`.',
  'Every concluded block belongs in a summary, whatever the cache break costs: an unfolded block stays in the request forever.'
].join('\n')

/**
 * The `fhcxt` tool: one action reads the block table, the other applies a batch of folds. Both run in
 * the plugin (no shell, no script), and `apply` commits the surface replacement immediately instead of
 * waiting for the next pre-step to adopt a file.
 *
 * @param deps - `stateFor(agent)`, `adopt(session, state, raw, origin, folds)`, and the plugin options.
 * @returns A registry-ready tool definition (plain object: `@deepseek-ai/dsh-tools` does not resolve
 * from this package, so `defineTool` is unavailable here).
 */
export function createFhcxtTool({ stateFor, adopt, options }) {
  return {
    name: 'fhcxt',
    description: FHCXT_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['survey', 'apply', 'recall'] },
        fold: { type: 'integer', description: 'recall: a fold event seq, as the listing prints it' },
        seq: { type: 'integer', description: 'recall: one original item, by its seq' },
        maxChars: { type: 'integer', description: 'recall: output cap in characters, 0 = uncapped' },
        folds: {
          type: 'array',
          description:
            'apply: one entry per `hint:` span, in the listed order, each starting at the `#a` it names and the last ending where the current step begins; an entry is [fromBlock, toBlock, summary], inclusive, covering no reminder block and no user message; `summary` = the conclusions only, no `Next:` line; include every fold in one apply call'
        }
      },
      required: ['action'],
      additionalProperties: false
    },
    isConcurrencySafe: args => args.action === 'survey',
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(_args, value) {
        return [{ type: 'text', text: String(value.rendered ?? '') }]
      }
    },
    async execute(args, exec) {
      const agent = exec.agent
      if (!agent) throw new Error('fhcxt requires a live calling agent')
      const session = agent.session
      const state = stateFor(agent)

      // A misspelled action used to fall through into the apply branch and fold whatever `folds`
      // carried, so a typo silently rewrote the history the caller was only trying to inspect.
      if (args.action !== 'survey' && args.action !== 'apply' && args.action !== 'recall') {
        return {
          action: 'invalid',
          ok: false,
          rendered: `context edit not applied: unknown action ${JSON.stringify(args.action)}; use "survey", "apply" or "recall"`
        }
      }
      if (args.action === 'recall') {
        // The originals a fold replaced, read from the session log. The log keeps every event, so
        // nothing is archived beside the context file and undo costs a read, not a re-run.
        if (args.maxChars !== undefined && (!Number.isInteger(args.maxChars) || args.maxChars < 0)) {
          return {
            action: 'recall',
            ok: false,
            rendered: `recall refused: maxChars must be a non-negative integer, got ${JSON.stringify(args.maxChars)}`
          }
        }
        const maxChars =
          args.maxChars === undefined
            ? Number.isInteger(options.recallMaxChars) && options.recallMaxChars >= 0
              ? options.recallMaxChars
              : DEFAULTS.recallMaxChars
            : args.maxChars
        const wantSeq = Number.isInteger(args.seq) ? args.seq : null
        const wantFold = Number.isInteger(args.fold) ? args.fold : null
        if (wantSeq !== null && wantFold !== null) {
          return { action: 'recall', ok: false, rendered: 'recall refused: pass {seq} or {fold}, not both' }
        }
        const index = await foldIndex(session, state)
        const { folds } = index
        if (folds.length === 0) {
          return { action: 'recall', ok: false, rendered: 'no folds in this session yet; nothing to recall' }
        }
        const eventBySeq = new Map(index.events.map(event => [Number(event.seq), event]))
        const itemsOf = seqs =>
          seqs
            .map(seq => {
              const event = eventBySeq.get(seq)
              if (event === undefined) return null
              return itemOf(event, value => session.deriveEventMessage(value), 0, seq)
            })
            .filter(item => item !== null)
        const foldLine = fold => {
          const tokens = itemsOf(fold.sourceEventSeqs).reduce(
            (total, item) => total + pricedToken(item, state.reminder),
            0
          )
          const span = fold.startSeq === fold.endSeq ? `${fold.startSeq}` : `${fold.startSeq}-${fold.endSeq}`
          const count = fold.sourceEventSeqs.length
          return `fold ${fold.seq}: seqs ${span} (${count} item${count === 1 ? '' : 's'}, ${short(tokens)} tok)`
        }
        const list = () => `folds (newest first):\n${[...folds].reverse().map(foldLine).join('\n')}`
        if (wantSeq === null && wantFold === null) {
          return {
            action: 'recall',
            ok: true,
            rendered: `${list()}\nAsk with {fold} for every original item of one fold, or {seq} for one item's full text.`
          }
        }
        if (wantSeq !== null) {
          const owner = folds.find(fold => fold.sourceEventSeqs.includes(wantSeq))
          if (owner === undefined) {
            return {
              action: 'recall',
              ok: false,
              rendered: `seq ${wantSeq} is not in any folded span\n${list()}`
            }
          }
          const item = itemsOf([wantSeq])[0]
          if (item === undefined) {
            return {
              action: 'recall',
              ok: false,
              rendered: `seq ${wantSeq} carries no model message (system/developer or not a message)`
            }
          }
          return { action: 'recall', ok: true, rendered: clipRecall(renderRecallItem(item), maxChars) }
        }
        const fold = folds.find(entry => entry.seq === wantFold)
        if (fold === undefined) {
          return { action: 'recall', ok: false, rendered: `no fold with event seq ${wantFold}\n${list()}` }
        }
        const items = itemsOf(fold.sourceEventSeqs)
        if (items.length === 0) {
          return { action: 'recall', ok: false, rendered: `fold ${fold.seq} has no model messages to recall` }
        }
        return {
          action: 'recall',
          ok: true,
          rendered: clipRecall(items.map(renderRecallItem).join('\n\n'), maxChars)
        }
      }
      if (args.action === 'survey') {
        const note =
          Array.isArray(args.folds) && args.folds.length > 0 ? '\nNote: survey is read-only; folds are ignored.' : ''
        // The table printed here is the one the next `apply` may resolve against: reading it is what
        // clears the staleness a fold left behind.
        state.foldedTable = null
        return { action: 'survey', rendered: renderSurvey({ session, state, options }) + note }
      }

      const view = buildItems(session, options.maxItemChars)
      const ranges = blockRanges(view)
      // The numbers in a refusal are what the model has to act on, and a refusal is the one reply it
      // cannot afford to answer with another survey: the survey call is itself two new blocks, so the
      // table it printed is already stale by the time the retry resolves. Naming the table's size here
      // lets the retry fix its endpoints without spending the round trip.
      const reminders = ranges.filter(range => range.reminder).length
      const table = `${ranges.length} blocks, ${reminders} of them reminder lines`
      // A fold replaces a run of blocks with one note, so every block below it moves up. The numbers a
      // second call carries were resolved against the table the first call already shortened, and
      // `foldsToItems` would fold whatever now sits at those numbers while the reply still said
      // `applied:` — the evidence the model meant to keep, silently gone. Refuse until it re-reads the
      // table, and say what the batching would have cost instead.
      const shifted = state.foldedTable?.spans
      if (Array.isArray(shifted)) {
        // A one-block fold moves nothing, so only the spans that shortened the table are worth naming.
        const shifts = shifted
          .filter(([from, to]) => to > from)
          .map(([from, to]) => `#${from}-#${to} moved up by ${to - from}`)
          .join(', ')
        const moved = shifts.length === 0 ? '' : `; ${shifts}`
        return {
          action: 'apply',
          ok: false,
          rendered: `context edit not applied: the previous apply renumbered this table (it now has ${table}), so these block numbers point at other blocks${moved} — run fhcxt survey before retrying`
        }
      }
      const folds = []
      for (const entry of args.folds ?? []) {
        if (!Array.isArray(entry) || entry.length !== 3) {
          return {
            action: 'apply',
            ok: false,
            rendered: 'context edit not applied: every fold is [fromBlock, toBlock, summary]'
          }
        }
        const [from, to] = entry
        const summary = typeof entry[2] === 'string' ? entry[2].trim() : ''
        if (!Number.isInteger(from) || !Number.isInteger(to)) {
          return {
            action: 'apply',
            ok: false,
            rendered: `context edit not applied: folds need integer block numbers, got ${JSON.stringify(from)}-${JSON.stringify(to)}`
          }
        }
        if (from < 1 || to > ranges.length || from > to) {
          return {
            action: 'apply',
            ok: false,
            rendered: `context edit not applied: fold #${from}-#${to} is outside the block table (1..${ranges.length}) or backwards — the table now has ${table}`
          }
        }
        // A reminder line is re-injected every step, so folding it saves nothing and the next step puts an
        // identical block back. Allowing it as an endpoint made a fold look successful while the tokens
        // stayed, and the retry then resolved its numbers against a table that had grown.
        const reminderAt = [from, to].find(block => ranges[block - 1].reminder === true)
        if (reminderAt !== undefined) {
          return {
            action: 'apply',
            ok: false,
            rendered: `context edit not applied: #${reminderAt} is a reminder line, re-injected every step and not foldable; pick the block before or after it — the table now has ${table}`
          }
        }
        if (summary.length === 0) {
          return {
            action: 'apply',
            ok: false,
            rendered: `context edit not applied: fold #${from}-#${to} has an empty summary`
          }
        }
        const start = ranges[from - 1].start
        const end = ranges[to - 1].end
        const authority = instructionAuthority(view)
        const authorityBlock =
          authority === undefined
            ? -1
            : ranges.findIndex(
                (range, index) =>
                  index + 1 >= from &&
                  index + 1 <= to &&
                  view.slice(range.start, range.end + 1).some(item => item.seq === authority)
              )
        if (authorityBlock >= 0) {
          return {
            action: 'apply',
            ok: false,
            rendered: `context edit not applied: fold #${from}-#${to} covers block #${authorityBlock + 1}, the workspace instructions in force; fold around it — the table now has ${table}`
          }
        }
        const userBlock = ranges.findIndex(
          (range, index) =>
            index + 1 >= from && index + 1 <= to && view.slice(range.start, range.end + 1).some(isUserUtterance)
        )
        if (userBlock >= 0) {
          return {
            action: 'apply',
            ok: false,
            rendered: `context edit not applied: fold #${from}-#${to} covers user message block #${userBlock + 1}; user messages are kept verbatim and in order, so split the fold around it — the table now has ${table}`
          }
        }
        folds.push({ start, end, fromBlock: from, toBlock: to, from: view[start].seq, to: view[end].seq, summary })
      }
      // `foldsToItems` keys runs by their first surface index, so two runs that overlap silently drop the
      // later one while the reply still says `applied:` — the model then believes it folded both, and the
      // evidence it thought was summarized is still in the surface. Refuse instead.
      const ordered = [...folds].sort((left, right) => left.start - right.start)
      for (let index = 1; index < ordered.length; index += 1) {
        if (ordered[index].start <= ordered[index - 1].end) {
          return {
            action: 'apply',
            ok: false,
            rendered: `context edit not applied: folds #${ordered[index - 1].fromBlock}-#${ordered[index - 1].toBlock} and #${ordered[index].fromBlock}-#${ordered[index].toBlock} overlap; send them as one span, or re-survey and retry — the table now has ${table}`
          }
        }
      }
      if (folds.length === 0) {
        return {
          action: 'apply',
          ok: false,
          rendered: 'context edit not applied: folds is empty, so the call would change nothing'
        }
      }
      const items = foldsToItems(view, folds)
      const result = await adopt(session, state, JSON.stringify({ items }), 'tool', folds)
      // Only a committed fold renumbers the table; a refusal left the surface as the numbers describe it.
      if (result.ok === true) {
        state.foldedTable = {
          blocks: ranges.length,
          spans: folds.map(({ fromBlock, toBlock }) => [fromBlock, toBlock])
        }
      }
      return { action: 'apply', ok: result.ok === true, rendered: state.status.text ?? '' }
    }
  }
}

/**
 * Register the editable-context mirror and the reminder for every agent in this composition.
 * @param ctx - preset-scoped plugin context; listeners are disposed with it.
 * @param config - file placement and reminder options.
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
  const { curate } = createDelegate({ options, debug, llmOf: () => serviceOf('llm'), adopt })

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

  ctx.on(
    'agent/pre-step',
    async (payload, next) => {
      const { agent, turn, step } = payload
      const session = agent.session
      // The tools service may come up after this plugin mounted (or after a reload): the first step
      // of an existing agent is another chance to register, and the attempt is idempotent.
      registerFhcxt()
      const state = stateFor(agent)

      // The model may have edited the file during its last tool call: adopt it before this request.
      let raw = null
      try {
        raw = readFileSync(state.path, 'utf8')
      } catch {
        raw = null
      }
      // Adopt only a file this session wrote: a workspace can hold more than one session, and another
      // session's file must not be read as an edit of this one's context.
      if (state.surface.written !== null && raw !== null && raw !== state.surface.written && raw !== state.blocked) {
        await adopt(session, state, raw)
      }

      // Re-mirror the surface, but never over an edit we could not apply.
      const pristine = state.surface.written === null || raw === null || raw === state.surface.written
      if (pristine) {
        const items = buildItems(session, options.maxItemChars)
        if (state.surface.written === null || JSON.stringify(items) !== JSON.stringify(state.surface.view)) {
          write(state, items, state.status.text, state.surface.lastStepInput)
        }
      }

      const decision = await next()
      if (decision.kind === 'reject' || options.reminder === false) return decision

      scanUsage(session, state)
      record(state, measure(session, state))
      // The first pre-step runs before the loop commits its system prompt and the question, so the
      // surface is empty there: the admitted messages are the only thing to count.
      const pendingChars = (decision.messages ?? []).reduce(
        (total, message) =>
          total +
          (Array.isArray(message.content) ? message.content : []).reduce(
            (chars, block) => chars + (block.type === 'text' ? block.text.length : 0),
            0
          ),
        0
      )
      if (pendingChars > 0) {
        const contextTokens = state.reminder.tokens ?? 0
        record(state, {
          contextTokens: contextTokens + Math.ceil(pendingChars / 3.6),
          estimated: state.reminder.estimated === true || contextTokens === 0
        })
      }
      if (state.reminder.baselineTokens === null && state.surface.lastStepInput > 0) {
        // The first report after an edit still counts the request made *before* it. Adopting that size
        // would print a negative `since last edit` and would make `curateSinceEdit` climb back through
        // the whole compressed amount before it can fire. Skip it; the next report is the edited surface.
        if (state.reminder.baselineStale) {
          state.reminder.baselineStale = false
        } else {
          state.reminder.baselineTokens = state.reminder.tokens ?? 0
          // This report is the first one that measures the edited surface, so it is where the pending
          // `after` becomes a real number and the status line can finally state both ends.
          const edit = state.status.edit
          if (edit !== null && edit.after === null) {
            state.status.edit = { ...edit, after: state.surface.lastStepInput }
            if (edit.origin === 'delegated' && edit.announce !== true) {
              // Silent fold: the size line would re-announce an edit the model was deliberately not told
              // about, and the file already carries the folded items.
              state.status.edit = { ...edit, after: state.surface.lastStepInput }
            } else {
              const verb =
                edit.origin === 'delegated'
                  ? `curate delegation applied: ${edit.changes} change${edit.changes === 1 ? '' : 's'} folded into ${foldRanges(edit.folds)}`
                  : `context edit applied: ${edit.changes} change${edit.changes === 1 ? '' : 's'}`
              state.status.set(
                `${verb}, ${grouped(edit.before)} -> ${grouped(state.surface.lastStepInput)} context tokens.`
              )
            }
            // The edit wrote a placeholder status; keep the file and the reminder from disagreeing. Build
            // fresh: writing the stale `state.surface.view` back would make the file lag the surface, and the
            // next delegated plan would resolve its block numbers against that stale listing.
            write(state, buildItems(session, options.maxItemChars), state.status.text, state.surface.lastStepInput)
          }
        }
      }
      let text = reminderText({ state, options })
      if (debugOn) {
        const reasons = state.reminder.verdict?.reasons ?? []
        debug(
          `reminder: ${state.reminder.tokens ?? '?'} tokens, ${reasons.length > 0 ? `trigger ${reasons.join('; ')}` : 'no trigger'}`
        )
      }
      // The reminder asked for curation: do it here instead of asking the model to edit the file. The
      // request this step is about to send still carries the pre-edit surface, so the reminder line reports
      // what happened rather than pretending the step already saw the shorter context.
      if (options.curateDelegation === true && text !== null && text.startsWith(REMINDER_OPEN)) {
        const delegated = await curate(session, state)
        debug(
          delegated.rejected !== undefined
            ? `delegate: not applied — ${delegated.rejected}`
            : `delegate: applied — ${delegated.status}`
        )
        if (delegated.rejected !== undefined) {
          state.status.delegation = { outcome: 'failed', reason: delegated.rejected }
          state.status.set(`curate delegation did not apply: ${delegated.rejected}`)
        } else {
          record(state, measure(session, state))
          // What the status line cannot carry: the plan was accepted, so the reminder line reads
          // `delegated: folded in the background, the rest is yours` either way — but whether the fold
          // left the surface under the thresholds decides if the model still has to fold, and is the
          // number a threshold tune is judged by.
          const after = state.reminder.tokens ?? 0
          debug(
            `delegate: applied — ${delegated.status ?? 'no status line'}; after fold ${after > 0 ? `${short(after)} tokens` : 'size unknown'} (absolute ${short(options.curateAtContext)}, growth ${short(options.curateSinceEdit)})${after > 0 && after > options.curateAtContext ? ', still over the absolute line' : ''}`
          )
        }
        text = reminderText({ state, options, reuse: true })
      }
      state.status.endStep()
      // Silence is the common case: only a step that must curate, or a status, produces a reminder line.
      if (text === null) return decision
      const message = {
        id: randomUUID(),
        role: 'user',
        content: [{ type: 'text', text }],
        source: { kind: 'fhcxt-reminder', form: 'reminder', summary: `fhcxt compress, turn ${turn} step ${step}` }
      }
      // Step 1 of a turn: the message being answered is not on the surface yet, so the reminder rides with
      // the admitted messages and lands after it. Later steps: the tool results are already committed,
      // so appending keeps the reminder last.
      if (step === 1 && decision.messages.length > 0) return { ...decision, messages: [...decision.messages, message] }
      session.append('user/message', message, { surfaceOp: 'append' })
      return decision
    },
    { prepend: true }
  )
}

// The public contract `docs/reference/` documents. Each name is defined in the module that owns the
// behaviour; this file only assembles the plugin, so a re-export here is a pointer, not a second copy.
export {
  approxTokens,
  blockIsEmpty,
  blockRanges,
  cacheTailNote,
  contextBreakdown,
  instructionAuthority,
  isReminderItem,
  itemTokens,
  pricedToken,
  resolveContextPath,
  tailHint,
  withPrices
} from './lib/surface.js'
export { curationPrompt, foldsToItems, parseCurationPlan, summaryTiersText } from './lib/prompt.js'
export { planEdits } from './lib/plan.js'
export { curateHints, curateReason, reminderText } from './lib/reminder.js'
export { renderSurvey } from './lib/survey.js'
