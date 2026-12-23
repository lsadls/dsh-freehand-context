/**
 * Fold intake: one judgement of a proposed fold, and the two voices that render it.
 *
 * The `apply` action and the delegated plan both turn block numbers into folds, and each used to
 * re-derive the same sequence — normalize an endpoint, judge the range with `foldRangeProblem`, refuse
 * an empty summary, refuse an overlap with an accepted fold, build the fold object. The judgement is
 * here once; what stays apart is the wording, because the two entry points speak to different readers
 * (the model reading a tool reply speaks in blocks, the auxiliary model's plan is rejected in the
 * listing's own voice) and their priority orders differ where more than one problem holds at once.
 *
 * `APPLY_VOICE` reports every bad entry and keeps the legal ones; the caller renders each as
 * `fold <label> (<detail>)`. `PLAN_VOICE` stops at the first problem (the caller rejects the plan);
 * `label` is the whole leading phrase (`fold #3-#5`, `fold "a"-"b"`) and `detail` appends to it, with
 * `label: null` for a problem about the entry's shape rather than its span.
 *
 * @module lib/foldIntake
 */
import { blockNumber, foldRangeProblem } from './blocks.js'

/** The `apply` action's voice: block numbers, one problem per skipped entry. */
export const APPLY_VOICE = 'apply'

/** The delegated plan's voice: the listing's wording, and the plan is rejected on its first problem. */
export const PLAN_VOICE = 'plan'

/**
 * Judge proposed folds against the current block table.
 * @param view - surface items.
 * @param table - `blocks(view)`; the numbers the caller printed.
 * @param entries - the proposed folds: `[fromBlock, toBlock, summary]` arrays (`APPLY_VOICE`) or
 *   `{ from, to, summary }` objects (`PLAN_VOICE`).
 * @param voice - which entry point is asking; decides the shape accepted and the wording.
 * @returns `{ folds, problems }`: the accepted folds (with surface indices, block numbers, seqs and the
 *   trimmed summary) and the rejected entries, in the order they appeared.
 */
export function intakeFolds({ view, table, entries, voice = APPLY_VOICE }) {
  const folds = []
  const problems = []
  // The delegated plan's overlap check answers the fold it would collide with by its end block; the
  // apply voice names the accepted fold it overlaps.
  let previousEnd = -1
  let previousTo = 0
  for (const entry of entries) {
    if (voice === PLAN_VOICE && problems.length > 0) break
    const judged =
      voice === PLAN_VOICE
        ? planEntry({ entry, view, table, previousEnd, previousTo })
        : applyEntry({ entry, view, table, folds })
    if (!('fold' in judged)) {
      problems.push(judged.problem)
      continue
    }
    folds.push(judged.fold)
    if (voice === PLAN_VOICE) {
      previousEnd = judged.fold.end
      previousTo = judged.fold.toBlock
    }
  }
  return { folds, problems }
}

/**
 * Normalize one endpoint pair and its summary, shared by both voices.
 * @returns `{ startBlock, endBlock, summary }`: the block numbers (`undefined` for an endpoint that is
 *   not a number at all) and the trimmed summary.
 */
function endpointsOf({ from, to, summary }) {
  return {
    startBlock: blockNumber(from),
    endBlock: blockNumber(to),
    summary: typeof summary === 'string' ? summary.trim() : ''
  }
}

/** The fold object every consumer reads: surface indices, block numbers, seqs, trimmed summary. */
function foldOf({ view, table, startBlock, endBlock, summary }) {
  const start = table[startBlock - 1].start
  const end = table[endBlock - 1].end
  return { start, end, fromBlock: startBlock, toBlock: endBlock, from: view[start].seq, to: view[end].seq, summary }
}

/** One `[fromBlock, toBlock, summary]` entry as the `apply` action reads it. */
function applyEntry({ entry, view, table, folds }) {
  if (!Array.isArray(entry) || entry.length !== 3) {
    return { problem: { label: JSON.stringify(entry), detail: 'every fold is [fromBlock, toBlock, summary]' } }
  }
  // A pasted JSON array often carries the hint's numbers as strings ("5"). They name the same block, so
  // normalize them instead of spending two more calls on a rejected batch.
  const { startBlock, endBlock, summary } = endpointsOf({ from: entry[0], to: entry[1], summary: entry[2] })
  if (!Number.isInteger(startBlock) || !Number.isInteger(endBlock)) {
    return {
      problem: {
        label: JSON.stringify([entry[0], entry[1]]),
        detail: `need integer block numbers (quoted digits are accepted), got ${JSON.stringify(entry[0])}-${JSON.stringify(entry[1])}`
      }
    }
  }
  const label = `#${startBlock}-#${endBlock}`
  const verdict = foldRangeProblem(table, startBlock, endBlock)
  if (verdict?.kind === 'backwards') {
    return { problem: { label, detail: 'backwards, give the lower block number first' } }
  }
  if (verdict?.kind === 'bounds') {
    return { problem: { label, detail: `outside the block table (1..${table.length})` } }
  }
  if (summary.length === 0) {
    return { problem: { label, detail: 'empty summary, the hint\'s "" is a placeholder to replace' } }
  }
  if (verdict?.kind === 'authority') {
    return {
      problem: {
        label,
        detail: `covers block #${verdict.block}, the workspace instructions in force, fold around it`
      }
    }
  }
  if (verdict?.kind === 'user') {
    return {
      problem: {
        label,
        detail: `covers user message block #${verdict.block}, user messages are kept verbatim and in order, split the fold around it`
      }
    }
  }
  if (verdict !== undefined) return { problem: { label, detail: verdict.detail } }
  const start = table[startBlock - 1].start
  const end = table[endBlock - 1].end
  // `foldsToItems` keys runs by their first surface index, so an overlapping run would be dropped while
  // the reply still said `applied:`; the first entry keeps its span and the later one is skipped by name.
  const clash = folds.find(fold => start <= fold.end && fold.start <= end)
  if (clash !== undefined) {
    return {
      problem: { label, detail: `overlaps fold #${clash.fromBlock}-#${clash.toBlock}, send them as one span` }
    }
  }
  return { fold: foldOf({ view, table, startBlock, endBlock, summary }) }
}

/** One `{ from, to, summary }` entry as the delegated plan reads it. */
function planEntry({ entry, view, table, previousEnd, previousTo }) {
  if (entry === null || typeof entry !== 'object') {
    return { problem: { label: null, detail: 'every fold must be an object' } }
  }
  const { from, to } = entry
  const { startBlock, endBlock, summary } = endpointsOf({ from, to, summary: entry.summary })
  if (
    startBlock === undefined ||
    endBlock === undefined ||
    startBlock < 1 ||
    startBlock > table.length ||
    endBlock < 1 ||
    endBlock > table.length
  ) {
    return {
      problem: {
        label: `fold ${JSON.stringify(from)}-${JSON.stringify(to)}`,
        detail: `: an endpoint is not a block number in the list (1..${table.length})`
      }
    }
  }
  const label = `fold #${startBlock}-#${endBlock}`
  if (startBlock > endBlock) return { problem: { label, detail: ' is backwards' } }
  if (summary.length === 0) return { problem: { label, detail: ': the summary is empty' } }
  const startIndex = table[startBlock - 1].start
  const endIndex = table[endBlock - 1].end
  if (startIndex <= previousEnd) {
    return {
      problem: {
        label,
        detail: ` overlaps the fold that ends at #${previousTo}; start this one at #${previousTo + 1}`
      }
    }
  }
  const items = view.slice(startIndex, endIndex + 1)
  const verdict = foldRangeProblem(table, startBlock, endBlock)
  if (verdict?.kind === 'authority') {
    return {
      problem: { label, detail: ` covers item ${verdict.seq}, the workspace instructions in force; fold around it` }
    }
  }
  if (verdict?.kind === 'user') {
    return {
      problem: {
        label,
        detail: ` covers user message item ${verdict.seq}; user messages are kept verbatim and in order. Split the fold around that block`
      }
    }
  }
  if (!items.some(item => item.role === 'tool')) return { problem: { label, detail: ' contains no tool item' } }
  if (verdict !== undefined) return { problem: { label, detail: `: ${verdict.detail ?? verdict.kind}` } }
  return { fold: foldOf({ view, table, startBlock, endBlock, summary }) }
}
