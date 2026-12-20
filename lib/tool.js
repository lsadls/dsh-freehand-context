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
import {
  blockNumber,
  blocks,
  clearFoldedTable,
  foldRangeProblem,
  foldedTableRefusal,
  recordFoldedTable
} from './blocks.js'
import { DEFAULTS } from './options.js'
import { foldsToItems } from './prompt.js'
import { clipRecall, foldIndex, renderRecallItem } from './recall.js'
import { buildItems, isUserUtterance, itemOf } from './surface.js'
import { renderSurvey } from './survey.js'

/** Human/agent-facing description: the three actions share one tool, so each section names its own. */
const FHCXT_DESCRIPTION = [
  'The survey line `Call fhcxt apply at next step` asks for the call; its table ends with `hint:folds=[[from,to,""],...]`.',
  'survey: print the current table: `request=` last request size (`context=` estimate before any usage), `aim=` fold target size.',
  'apply: paste the hint array as `folds`: every `""` is your summary (non-empty, conclusions only, no `Next:` line or narration); from/to are table block numbers, not seqs, and quoted digits are read as integers; no draft, no second survey, send it in the same step.',
  "recall: read folded originals by seq range, range=[[from,to],...]; pass the folded originals' own seqs, not the replacement note's seq; each item headed with its fold, skipped seqs noted at the end."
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
        range: {
          type: 'array',
          description:
            "recall: [[fromSeq, toSeq], ...] inclusive ranges, always a list of pairs; seqs are the folded originals' own seqs, not the replacement note's seq"
        },
        maxChars: { type: 'integer', description: 'recall: char cap, 0 = uncapped' },
        folds: {
          type: 'array',
          description:
            'apply: the hint array verbatim, every `""` replaced by a non-empty conclusions-only summary; from/to are block numbers from the table, not seqs, quoted digits accepted; one call for all, no draft'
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
        const rendered = renderSurvey({ session, state, options })
        // The model asked for the table, so it now owes the fold: the gate refuses every other call
        // until an `apply` lands. A table with no fold span arms nothing — there would be no call to
        // release it with.
        if (/^hint:folds=/m.test(rendered)) {
          state.gate.arm()
        }
        return { action: 'survey', rendered: rendered + note }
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
  const ranges = args.range
  if (!Array.isArray(ranges) || ranges.length === 0) {
    return { action: 'recall', ok: false, rendered: 'recall refused: pass range as [[fromSeq, toSeq], ...]' }
  }
  const spans = []
  const problems = []
  for (const entry of ranges) {
    if (!Array.isArray(entry) || entry.length !== 2 || !Number.isInteger(entry[0]) || !Number.isInteger(entry[1])) {
      problems.push(`every range entry is [fromSeq, toSeq], got ${JSON.stringify(entry)}`)
      continue
    }
    if (entry[0] > entry[1]) {
      problems.push(`range ${entry[0]}-${entry[1]} is backwards; give the lower seq first`)
      continue
    }
    spans.push(entry)
  }
  if (problems.length > 0) {
    return { action: 'recall', ok: false, rendered: `recall refused: ${problems.join('; ')}` }
  }
  const index = await foldIndex(session, state)
  const { folds } = index
  if (folds.length === 0) {
    return { action: 'recall', ok: false, rendered: 'no folds in this session yet; nothing to recall' }
  }
  const eventBySeq = new Map(index.events.map(event => [Number(event.seq), event]))
  const ownerOf = seq => folds.find(fold => fold.sourceEventSeqs.includes(seq))
  // Every seq that can be named: log events and fold sources. Walking them instead of the integers
  // in a span keeps a wide range like [1, 1000000] from enumerating what never existed.
  const known = [...new Set([...eventBySeq.keys(), ...folds.flatMap(fold => fold.sourceEventSeqs)])].sort(
    (left, right) => left - right
  )
  const seen = new Set()
  const blocks = []
  // Skipped seqs are grouped by reason and their consecutive runs compressed: a wide range can name
  // dozens of unfolded seqs, and one `seq N (reason)` per entry read longer than the recall itself.
  const skipped = new Map()
  const skipSeq = (seq, reason) => {
    const list = skipped.get(reason) ?? []
    list.push(seq)
    skipped.set(reason, list)
  }
  for (const [from, to] of spans) {
    for (const seq of known) {
      if (seq < from) continue
      if (seq > to) break
      if (seen.has(seq)) continue
      seen.add(seq)
      const fold = ownerOf(seq)
      if (fold === undefined) {
        skipSeq(seq, 'not in any fold')
        continue
      }
      const event = eventBySeq.get(seq)
      const item = event === undefined ? null : itemOf(event, value => session.deriveEventMessage(value), 0, seq)
      if (item === null) {
        skipSeq(seq, 'no model message')
        continue
      }
      blocks.push(renderRecallItem(item, fold.seq))
    }
  }
  const rangesOf = seqs => {
    const out = []
    let start = null
    let prev = null
    for (const seq of [...seqs].sort((left, right) => left - right)) {
      if (start === null) {
        start = seq
      } else if (seq !== prev + 1) {
        out.push(start === prev ? `${start}` : `${start}-${prev}`)
        start = seq
      }
      prev = seq
    }
    if (start !== null) out.push(start === prev ? `${start}` : `${start}-${prev}`)
    return out.join(', ')
  }
  const note =
    skipped.size === 0
      ? ''
      : `\nskipped: ${[...skipped].map(([reason, seqs]) => `${reason}: ${rangesOf(seqs)}`).join('; ')}`
  if (blocks.length === 0) {
    return {
      action: 'recall',
      ok: false,
      rendered: `recall refused: no items in range; recall reads folded originals, so pass their own seqs, not a replacement note's seq${note}`
    }
  }
  return { action: 'recall', ok: true, rendered: clipRecall(blocks.join('\n\n'), maxChars) + note }
}

/** `apply`: resolve block ranges against the current table and commit them through `adopt()`. */
async function applyFolds(args, { session, state, adopt, options }) {
  const view = buildItems(session, options.maxItemChars)
  const table = blocks(view)
  // The numbers in a refusal are what the model has to act on, and a refusal is the one reply it
  // cannot afford to answer with another survey: the survey call is itself two new blocks, so the
  // table it printed is already stale by the time the retry resolves. Naming the table's size here
  // lets the retry fix its endpoints without spending the round trip.
  const surveys = table.filter(block => block.survey).length
  const size = `${table.length} blocks, ${surveys} of them survey lines`
  const foldsRefusal = detail => ({
    action: 'apply',
    ok: false,
    rendered: `context edit not applied: folds must be an array of [fromBlock, toBlock, summary]${detail}; the table now has ${size}`
  })
  // A fold replaces a run of blocks with one note, so every block below it moves up. The numbers a
  // second call carries were resolved against the table the first call already shortened, and
  // `foldsToItems` would fold whatever now sits at those numbers while the reply still said
  // `applied:` — the evidence the model meant to keep, silently gone. Refuse until it re-reads the
  // table, and say what the batching would have cost instead.
  const stale = foldedTableRefusal(state)
  if (stale !== null) return { action: 'apply', ok: false, rendered: `context edit not applied: ${stale}` }
  // Models sometimes send `folds` as a JSON-encoded string instead of the array. Iterating that
  // string char by char turned one bad call into a refusal naming dozens of single-character
  // "folds"; parse a JSON array, and refuse a non-array whole instead of walking it.
  let entries = args.folds
  if (typeof entries === 'string') {
    try {
      entries = JSON.parse(entries)
    } catch {
      return foldsRefusal(' (the string is not valid JSON)')
    }
  }
  if (entries !== undefined && entries !== null && !Array.isArray(entries)) {
    return foldsRefusal(`, got ${JSON.stringify(entries).slice(0, 80)}`)
  }
  const folds = []
  // A bad entry is skipped and named on a trailing line instead of refusing the whole batch: the
  // legal folds are independent runs, and one wrong endpoint should not cost the round trip that
  // commits the rest. The refusal only remains for a batch with nothing legal left in it.
  const skipped = []
  const skip = (label, reason) => skipped.push(`fold ${label} (${reason})`)
  for (const entry of entries ?? []) {
    if (!Array.isArray(entry) || entry.length !== 3) {
      skip(JSON.stringify(entry), 'every fold is [fromBlock, toBlock, summary]')
      continue
    }
    // A pasted JSON array often carries the hint's numbers as strings ("5"). They name the same
    // block, so normalize them instead of spending two more calls on a rejected batch.
    const from = blockNumber(entry[0])
    const to = blockNumber(entry[1])
    const summary = typeof entry[2] === 'string' ? entry[2].trim() : ''
    if (!Number.isInteger(from) || !Number.isInteger(to)) {
      skip(
        JSON.stringify([entry[0], entry[1]]),
        `need integer block numbers (quoted digits are accepted), got ${JSON.stringify(entry[0])}-${JSON.stringify(entry[1])}`
      )
      continue
    }
    const label = `#${from}-#${to}`
    const verdict = foldRangeProblem(table, from, to)
    if (verdict?.kind === 'backwards') {
      skip(label, 'backwards, give the lower block number first')
      continue
    }
    if (verdict?.kind === 'bounds') {
      skip(label, `outside the block table (1..${table.length})`)
      continue
    }
    if (summary.length === 0) {
      skip(label, 'empty summary, the hint\'s "" is a placeholder to replace')
      continue
    }
    if (verdict !== undefined) {
      if (verdict.kind === 'authority') {
        skip(label, `covers block #${verdict.block}, the workspace instructions in force, fold around it`)
        continue
      }
      if (verdict.kind === 'user') {
        skip(
          label,
          `covers user message block #${verdict.block}, user messages are kept verbatim and in order, split the fold around it`
        )
        continue
      }
      skip(label, verdict.detail)
      continue
    }
    const start = table[from - 1].start
    const end = table[to - 1].end
    // `foldsToItems` keys runs by their first surface index, so an overlapping run would be dropped
    // while the reply still said `applied:`; the first entry keeps its span and the later one is
    // skipped by name.
    const clash = folds.find(fold => start <= fold.end && fold.start <= end)
    if (clash !== undefined) {
      skip(label, `overlaps fold #${clash.fromBlock}-#${clash.toBlock}, send them as one span`)
      continue
    }
    folds.push({ start, end, fromBlock: from, toBlock: to, from: view[start].seq, to: view[end].seq, summary })
  }
  const note = skipped.length === 0 ? '' : `\nskipped: ${skipped.join('; ')}`
  if (folds.length === 0) {
    return {
      action: 'apply',
      ok: false,
      rendered:
        skipped.length === 0
          ? 'context edit not applied: folds is empty, so the call would change nothing'
          : `context edit not applied: no legal folds — the table now has ${size}${note}`
    }
  }
  const items = foldsToItems(view, folds)
  const result = await adopt(session, state, JSON.stringify({ items }), 'tool', folds)
  // Only a committed fold renumbers the table; a refusal left the surface as the numbers describe it.
  if (result.ok === true) {
    recordFoldedTable(state)
    // The fold the table asked for has landed, so the gate opens again.
    state.gate.release()
  }
  // A committed fold renumbers the table, so the skipped entries' numbers are stale now: the note
  // names the way back instead of letting a retry hit the stale refusal.
  const retry = result.ok === true && skipped.length > 0 ? '; re-survey to retry them' : ''
  // Every folded answer now sits in the transcript as a `user`-role note, so the question this step
  // must answer is no longer the newest user-role line. Naming the last real user utterance in the
  // reply is the anchor that keeps the model from answering an older one.
  let continueLine = ''
  if (result.ok === true) {
    const after = buildItems(session, options.maxItemChars)
    let lastUtterance
    for (const item of after) if (isUserUtterance(item)) lastUtterance = item
    if (lastUtterance !== undefined) continueLine = `\nContinue user's last request: ${lastUtterance.text}`
  }
  return {
    action: 'apply',
    ok: result.ok === true,
    rendered: (state.status.text ?? '') + note + retry + continueLine
  }
}
