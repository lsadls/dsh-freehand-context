/**
 * Blocks: the foldable units of a surface, and what a fold range may cover.
 *
 * A block is the smallest foldable unit — an assistant item plus the results answering its calls — and
 * it is numbered from 1 in table order, so the survey table, the delegated prompt and `fhcxt` all name
 * the same span. This module owns that numbering, the legality judgement every entry point shares
 * (`foldRangeProblem` for a block range, `spanProblem` for a span of items), the `tailHint` fold shape,
 * and the renumbering guard a committed fold leaves behind. The rules live here once so the plan
 * validator, the delegated parser, the tool and the hint cannot disagree.
 *
 * @module lib/blocks
 */
import {
  instructionAuthority,
  isReminderItem,
  isUserUtterance,
  rangePairingProblem,
  short,
  tokensOf
} from './surface.js'

/**
 * Smallest foldable units in view order: an assistant call plus the results answering it is one block.
 *
 * This is the same rule `blocks()` and `tailHint` apply, and it has to be: the delegated prompt numbers
 * blocks, the model answers in block numbers, and the survey action shows the same numbers. A per-item
 * listing used to number items instead, so `#7` in the prompt named a different span than `#7` in the
 * survey table — a plan that read correctly folded the wrong thing.
 */
export function blockRanges(view) {
  const ranges = []
  let index = 0
  while (index < view.length) {
    const item = view[index]
    const pending = new Set((item.toolCalls ?? []).map(call => call.id).filter(id => id !== undefined && id !== null))
    let end = index
    while (pending.size > 0 && end + 1 < view.length) {
      const next = view[end + 1]
      if (next.callId === undefined || next.callId === null || !pending.has(next.callId)) break
      pending.delete(next.callId)
      end += 1
    }
    ranges.push({ start: index, end, reminder: isReminderItem(item) })
    index = end + 1
  }
  return ranges
}

/**
 * True when no item in a block carries text. Such a block is the step in flight (an assistant message
 * with reasoning and a tool call but no text) or a retired snapshot that left nothing behind: its
 * survey line reads `empty`, and a fold over it can only produce a placeholder summary.
 * @param items - the items one block spans.
 */
export const blockIsEmpty = items => items.every(item => String(item.text ?? '').trim().length === 0)

/**
 * The block table every consumer reads: one object per block, numbered from 1, carrying the facts the
 * survey table, the delegated listing, the hint and the legality check each used to re-derive from the
 * slice. `tokens` is `tokensOf`, so a caller that priced the view first (`withPrices`) gets measured
 * prices and the others get the estimate.
 * @param view - surface items.
 * `authority` is the seq of the instruction snapshot in force when the block carries it, else
 * undefined.
 * @returns `[{ number, start, end, items, seqs, tokens, reminder, empty, user, authority }]`.
 */
export function blocks(view) {
  const authority = instructionAuthority(view)
  return blockRanges(view).map((range, index) => {
    const items = view.slice(range.start, range.end + 1)
    return {
      number: index + 1,
      start: range.start,
      end: range.end,
      items,
      seqs: items.map(item => item.seq),
      tokens: items.reduce((total, item) => total + tokensOf(item), 0),
      reminder: range.reminder === true,
      empty: blockIsEmpty(items),
      user: items.some(isUserUtterance),
      authority: authority !== undefined && items.some(item => item.seq === authority) ? authority : undefined
    }
  })
}

/**
 * What is wrong with one span of items, independent of the entry point that asked: the instruction
 * snapshot in force may not be covered, a user utterance may not be covered, and a tool call may not
 * be separated from the result that answers it. The caller renders its own refusal wording; the
 * judgement is this one function.
 * @param items - the items the span covers, in surface order.
 * @param authority - the seq of the instruction snapshot in force, or undefined.
 * @returns `{ kind: 'authority'|'user', seq, index }` (`index` into `items`) or
 *   `{ kind: 'pairing', detail }`, or undefined when the span is legal.
 */
export function spanProblem(items, authority) {
  if (authority !== undefined) {
    const index = items.findIndex(item => item.seq === authority)
    if (index >= 0) return { kind: 'authority', seq: authority, index }
  }
  const userIndex = items.findIndex(isUserUtterance)
  if (userIndex >= 0) return { kind: 'user', seq: items[userIndex].seq, index: userIndex }
  const detail = rangePairingProblem(items)
  if (detail !== undefined) return { kind: 'pairing', detail }
  return undefined
}

/**
 * What is wrong with a block range before its summary or its overlap is judged: the endpoints must be
 * block numbers in table order, and the covered blocks must pass `spanProblem`. A reminder line is a
 * block like any other: it is re-injected every step, so folding it away is legal and cheap.
 * @param table - `blocks(view)`.
 * @param from - first block number, 1-based.
 * @param to - last block number, inclusive.
 * @returns `{ kind, block?, seq?, detail? }`, or undefined when the range is legal. `block` is the
 *   block number of the offending item, which is what the refusal wording names.
 */
export function foldRangeProblem(table, from, to) {
  if (from > to) return { kind: 'backwards', from, to }
  if (from < 1 || to > table.length) return { kind: 'bounds', from, to, size: table.length }
  const covered = table.slice(from - 1, to)
  const authority = covered.find(block => block.authority !== undefined)?.authority
  const problem = spanProblem(
    covered.flatMap(block => block.items),
    authority
  )
  if (problem === undefined || problem.index === undefined) return problem
  let offset = 0
  for (const block of covered) {
    if (problem.index < offset + block.items.length) return { ...problem, block: block.number }
    offset += block.items.length
  }
  return problem
}

/**
 * The fold shape the reminder names: every foldable block, first to last. Context is a summary chain, so a
 * block no summary swallowed stays in the request forever; a short suffix that merely reaches `aim`
 * leaves the oldest evidence behind and buys one more reminder line. The hint therefore names the whole
 * span. The cache cost is deliberately absent: the model acts on the span, and a token figure beside
 * it is one more number to reconcile with the survey.
 * @param view - surface items.
 * @param table - `blocks(view)` when the caller already built it.
 * The output is the `folds` argument `apply` takes, so a caller pastes it without deriving a
 * boundary: `hint:folds=[[a,b,"<summary>"],...]`, or '' when the surface has no foldable block.
 */
export function tailHint(view, table = blocks(view)) {
  if (!Array.isArray(view) || view.length === 0) return ''
  // Real user messages are kept verbatim and in order, so they split the foldable surface: a hint
  // that crossed one would ask for a span the plan validator refuses. The instruction snapshot in
  // force is protected too: an older copy is retired automatically, but the one the model is working
  // under must stay, so a hint crossing it would name a span the validator refuses. A reminder line is
  // never a fold endpoint: it is re-injected every step, and `planEdits` retires it on its own, so
  // asking the model to spend a fold entry on one buys a summary of a line that is already gone.
  //
  // The same per-block `foldRangeProblem` the apply path runs decides what splits a run, so the hint
  // cannot name a span the validator refuses: a protected block (user, instructions in force) is one
  // such case, and so is a block that is illegal on its own — a call whose result is not in the
  // surface yet (the step in flight, when the model is calling this very tool) makes every span that
  // contains it pairing-illegal.
  const segments = []
  let runStart = null
  for (let index = 0; index < table.length; index += 1) {
    const block = table[index]
    if (foldRangeProblem(table, block.number, block.number) !== undefined) {
      if (runStart !== null) segments.push([runStart, index])
      runStart = null
      continue
    }
    if (runStart === null) runStart = index + 1
  }
  if (runStart !== null) segments.push([runStart, table.length])
  const folds = []
  for (const [startBlock, endBlock] of segments) {
    let first = null
    let last = null
    for (let number = startBlock; number <= endBlock; number += 1) {
      const block = table[number - 1]
      // An empty block is the step in flight: it has no text to summarize, so a fold over it yields a
      // placeholder summary. It is trimmed from the run's endpoints, and stays inside a span that
      // crosses it, where it is swallowed for free. A reminder block is trimmed the same way, for the
      // same reason: the plugin drops it, the model does not.
      if (block.empty || block.reminder) continue
      if (first === null) first = number
      last = number
    }
    if (first !== null) folds.push([first, last, '<summary>'])
  }
  return folds.length === 0 ? '' : `hint:folds=${JSON.stringify(folds)}`
}

/**
 * What a plan keeps below its last folded block, in the same shape `tailHint` reports: the blocks
 * that stay in context there, which the rewrite of the prefix forces to be pre-filled uncached once.
 * A delegated plan is produced by a model that never sees a cache bill, so the plugin states the
 * cost in `fhcxt status`.
 * @param view - surface items the plan was built from.
 * @param folds - `[{ fromBlock, toBlock }]`.
 * @returns a note fragment, or '' when the plan already folded through to the end.
 */
export function cacheTailNote(view, folds) {
  if (!Array.isArray(view) || !Array.isArray(folds) || folds.length === 0) return ''
  const table = blocks(view)
  const last = folds.reduce((max, fold) => Math.max(max, Number(fold.toBlock ?? 0)), 0)
  if (!(last > 0) || last >= table.length) return ''
  const tail = table.slice(last).reduce((sum, block) => sum + block.tokens, 0)
  if (tail <= 0) return ''
  return `; tail #${last + 1}-#${table.length} (${short(tail)}) pre-filled uncached once after the edit`
}

/**
 * Remember that a committed fold renumbered the table, and how each span shortened it. The state
 * field is the storage; the rule that reads it lives here.
 * @param state - session state carrying `foldedTable`.
 * @param blockCount - the table size the plan was resolved against.
 * @param folds - the committed folds, each with `fromBlock`/`toBlock`.
 */
export function recordFoldedTable(state, blockCount, folds) {
  state.foldedTable = {
    blocks: blockCount,
    spans: folds.map(({ fromBlock, toBlock }) => [fromBlock, toBlock])
  }
}

/** A table read clears the renumbering guard: the numbers are meaningful again. */
export function clearFoldedTable(state) {
  state.foldedTable = null
}

/**
 * The refusal a second `apply` gets while the previous one's numbers are stale. A fold replaces a run
 * of blocks with one note, so every block below it moves up: the numbers the second call carries were
 * resolved against a table the first call already shortened. A one-block fold moves nothing, so only
 * the spans that shortened the table are named.
 * @param state - session state carrying `foldedTable`.
 * @param table - the current table, rendered as `<n> blocks, <m> of them reminder lines`.
 * @returns the reason to refuse, or null when no fold has renumbered the table since the last read.
 */
export function foldedTableRefusal(state, table) {
  const shifted = state.foldedTable?.spans
  if (!Array.isArray(shifted)) return null
  const shifts = shifted
    .filter(([from, to]) => to > from)
    .map(([from, to]) => `#${from}-#${to} moved up by ${to - from}`)
    .join(', ')
  const moved = shifts.length === 0 ? '' : `; ${shifts}`
  return `the previous apply renumbered this table (it now has ${table}), so these block numbers point at other blocks${moved} — run fhcxt survey before retrying`
}
