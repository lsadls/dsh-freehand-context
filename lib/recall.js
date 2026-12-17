/**
 * Recall: the originals a fold replaced, read back from the session log.
 *
 * A fold leaves the log intact, so undo costs a read rather than a re-run: `foldIndex` collects the
 * `replace` ops, and the tool renders any seq range of their originals from the same events.
 *
 * @module lib/recall
 */
import { itemOf } from './surface.js'

/**
 * Every fold of this session, read from the session log instead of a side archive.
 *
 * The log already keeps the original events: a replacement event names its span and the seqs it
 * replaced, and those events stay in the log after leaving the surface. Each `replace` op is one fold
 * `{seq, startSeq, endSeq, sourceEventSeqs}`, where `seq` is the replacement event's own seq. Cached
 * by `session.seq`, since folds only appear when the log grows.
 * @returns `{atSeq, events, folds}`; events are the log slice the index was built from.
 */
export async function foldIndex(session, state) {
  const atSeq = Number(session.seq)
  if (state.recall !== null && state.recall !== undefined && state.recall.atSeq === atSeq) {
    return state.recall
  }
  const events = await session.readEvents(0, atSeq)
  const folds = []
  for (const event of events) {
    const op = event?.surfaceOp
    if (op === null || typeof op !== 'object' || op.op !== 'replace') continue
    folds.push({
      seq: Number(event.seq),
      startSeq: Number(op.startSeq),
      endSeq: Number(op.endSeq),
      sourceEventSeqs: Array.isArray(event.sourceEventSeqs) ? event.sourceEventSeqs.map(Number) : []
    })
  }
  const index = { atSeq, events, folds }
  state.recall = index
  return index
}

/** One original item of a fold, headed by its seq, role and fold; tool-call arguments stay attached. */
export function renderRecallItem(item, foldSeq) {
  const calls =
    Array.isArray(item.toolCalls) && item.toolCalls.length > 0
      ? `\n${item.toolCalls.map(call => `- call ${call.id} ${call.name} ${call.arguments}`).join('\n')}`
      : ''
  const fold = foldSeq === undefined ? '' : ` (fold ${foldSeq})`
  return `## seq ${item.seq} [${item.role}]${fold}${calls}\n${item.text ?? ''}`
}

/** Cut recall output at `maxChars` with an explicit marker instead of shortening it silently. */
export function clipRecall(text, maxChars) {
  if (maxChars <= 0 || text.length <= maxChars) return text
  const omitted = text.length - maxChars
  return `${text.slice(0, maxChars)}\n[recall truncated: ${omitted} more characters; narrow range or pass maxChars: 0 for the whole output]`
}
