/**
 * The `fhcxt` tool: `survey` prints the block table, `apply` commits a batch of folds, `recall` reads
 * the originals of a fold back from the session log.
 *
 * The tool is a thin face over the modules that own the behaviour: `lib/blocks.js` numbers the blocks
 * and judges a fold range, `lib/prompt.js` turns folds into the mirror's items, `lib/survey.js` renders
 * the table, `lib/recall.js` reads the log, and `adopt()` in `lib/curation.js` commits. Its own job is
 * the arguments: refusing bad input as text, and naming the table's size in a refusal so a retry needs
 * no second survey.
 *
 * @module lib/tool
 */
import { blocks, clearFoldedTable, foldRangeProblem, foldedTableRefusal, recordFoldedTable } from './blocks.js'
import { DEFAULTS } from './options.js'
import { foldsToItems } from './prompt.js'
import { clipRecall, foldIndex, renderRecallItem } from './recall.js'
import { buildItems, itemOf, pricedToken, short } from './surface.js'
import { renderSurvey } from './survey.js'

/** Human/agent-facing description: the three actions share one tool, so each section names its own. */
const FHCXT_DESCRIPTION = [
  'Context compression is entirely your responsibility. Called for by the `use fhcxt to compress now` line the plugin injects in a `<fhcxt-reminder>` block: fold the blocks you have concluded.',
  'survey prints the block table: `#n firstSeq-lastSeq tok preview`, ` reminder` = re-injected reminder line, `context=`/`aim=` = the size the trigger fired at and the target, and the `hint:` fold spans as its last line.',
  'apply folds block runs into notes, committed immediately: the `hint:` line `survey` prints names the fold ranges. Refusal: `context edit not applied: <reason>`.',
  'Every concluded block belongs in a summary, whatever the cache break costs: an unfolded block stays in the request forever.'
].join('\n')

/**
 * The `fhcxt` tool: one action reads the block table, one applies a batch of folds, one recalls a
 * fold's originals. All run in the plugin (no shell, no script), and `apply` commits the surface
 * replacement immediately instead of waiting for the next pre-step to adopt a file.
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
      if (args.action === 'recall') return recall(args, { session, state, options })
      if (args.action === 'survey') {
        const note =
          Array.isArray(args.folds) && args.folds.length > 0 ? '\nNote: survey is read-only; folds are ignored.' : ''
        // The table printed here is the one the next `apply` may resolve against: reading it is what
        // clears the staleness a fold left behind.
        clearFoldedTable(state)
        return { action: 'survey', rendered: renderSurvey({ session, state, options }) + note }
      }
      return applyFolds(args, { session, state, adopt, options })
    }
  }
}

/** `recall`: the originals a fold replaced, read from the session log. */
async function recall(args, { session, state, options }) {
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
    const tokens = itemsOf(fold.sourceEventSeqs).reduce((total, item) => total + pricedToken(item, state.reminder), 0)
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

/** `apply`: resolve block ranges against the current table and commit them through `adopt()`. */
async function applyFolds(args, { session, state, adopt, options }) {
  const view = buildItems(session, options.maxItemChars)
  const table = blocks(view)
  // The numbers in a refusal are what the model has to act on, and a refusal is the one reply it
  // cannot afford to answer with another survey: the survey call is itself two new blocks, so the
  // table it printed is already stale by the time the retry resolves. Naming the table's size here
  // lets the retry fix its endpoints without spending the round trip.
  const reminders = table.filter(block => block.reminder).length
  const size = `${table.length} blocks, ${reminders} of them reminder lines`
  // A fold replaces a run of blocks with one note, so every block below it moves up. The numbers a
  // second call carries were resolved against the table the first call already shortened, and
  // `foldsToItems` would fold whatever now sits at those numbers while the reply still said
  // `applied:` — the evidence the model meant to keep, silently gone. Refuse until it re-reads the
  // table, and say what the batching would have cost instead.
  const stale = foldedTableRefusal(state, size)
  if (stale !== null) return { action: 'apply', ok: false, rendered: `context edit not applied: ${stale}` }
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
    const verdict = foldRangeProblem(table, from, to)
    if (verdict !== undefined && (verdict.kind === 'bounds' || verdict.kind === 'backwards')) {
      return {
        action: 'apply',
        ok: false,
        rendered: `context edit not applied: fold #${from}-#${to} is outside the block table (1..${table.length}) or backwards — the table now has ${size}`
      }
    }
    // A reminder line is re-injected every step, so folding it saves nothing and the next step puts an
    // identical block back. Allowing it as an endpoint made a fold look successful while the tokens
    // stayed, and the retry then resolved its numbers against a table that had grown.
    if (verdict !== undefined && verdict.kind === 'reminder') {
      return {
        action: 'apply',
        ok: false,
        rendered: `context edit not applied: #${verdict.block} is a reminder line, re-injected every step and not foldable; pick the block before or after it — the table now has ${size}`
      }
    }
    if (summary.length === 0) {
      return {
        action: 'apply',
        ok: false,
        rendered: `context edit not applied: fold #${from}-#${to} has an empty summary`
      }
    }
    if (verdict !== undefined) {
      if (verdict.kind === 'authority') {
        return {
          action: 'apply',
          ok: false,
          rendered: `context edit not applied: fold #${from}-#${to} covers block #${verdict.block}, the workspace instructions in force; fold around it — the table now has ${size}`
        }
      }
      if (verdict.kind === 'user') {
        return {
          action: 'apply',
          ok: false,
          rendered: `context edit not applied: fold #${from}-#${to} covers user message block #${verdict.block}; user messages are kept verbatim and in order, so split the fold around it — the table now has ${size}`
        }
      }
      return {
        action: 'apply',
        ok: false,
        rendered: `context edit not applied: fold #${from}-#${to}: ${verdict.detail}`
      }
    }
    const start = table[from - 1].start
    const end = table[to - 1].end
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
        rendered: `context edit not applied: folds #${ordered[index - 1].fromBlock}-#${ordered[index - 1].toBlock} and #${ordered[index].fromBlock}-#${ordered[index].toBlock} overlap; send them as one span, or re-survey and retry — the table now has ${size}`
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
  if (result.ok === true) recordFoldedTable(state, table.length, folds)
  return { action: 'apply', ok: result.ok === true, rendered: state.status.text ?? '' }
}
