/**
 * The survey table: the block map the model reads before it folds.
 *
 * Block numbers are positions, so they stay legal endpoints after an edit; every number in the table
 * is priced through `withPrices`, the same function the mirror uses, so the survey and the file
 * cannot disagree about what an item costs.
 *
 * @module lib/survey
 */
import { DEFAULTS } from './options.js'
import { blockRanges, buildItems, isMeterItem, short, tokensOf, withPrices } from './surface.js'

/**
 * Render the block table plus the size summary `survey` prints. Mirrors `block_map`/`survey` from the
 * former Python helper: block numbers are positions, so they stay legal endpoints after any edit.
 */
export function renderSurvey({ session, state, options = DEFAULTS, preview = 50, top = 10 }) {
  const view = withPrices(buildItems(session, options.maxItemChars ?? 0), state.meter)
  const ranges = blockRanges(view)
  const tokens = item => tokensOf(item)
  const live = view.filter(item => !isMeterItem(item))
  const lines = []
  // `items=` counts surface items with meter lines removed, while block numbers include them, so the
  // two numbers differ and a model that reads `items=` as the block count folds one block too far and
  // pays a refusal. `blocks=` is the number the block table is numbered against.
  lines.push(
    `items=${live.length} blocks=${ranges.length} tok=${short(live.reduce((total, item) => total + tokens(item), 0))}`
  )
  const byRole = new Map()
  for (const item of live) {
    const slot = byRole.get(item.role) ?? [0, 0]
    slot[0] += 1
    slot[1] += tokens(item)
    byRole.set(item.role, slot)
  }
  if (byRole.size > 0) {
    lines.push(
      [...byRole]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([role, [count, size]]) => `${role}=${count}/${short(size)}`)
        .join(' | ')
    )
  }
  const meters = view.filter(isMeterItem)
  if (meters.length > 0) {
    lines.push(`meters=${meters.length} (${short(meters.reduce((total, item) => total + tokens(item), 0))}, drop)`)
  }
  if (state?.surface?.lastStepInput > 0) lines.push(`request=${short(state.surface.lastStepInput)}`)
  // The part no edit can reach, priced by the harness rather than by subtracting an estimate from the
  // request: the model needs it to see why `tok=` (foldable) is smaller than `request=`.
  const fixed = state?.meter?.breakdown
  if (fixed !== null && fixed !== undefined) {
    lines.push(`fixed=system ${short(fixed.systemTokens)} + tools ${short(fixed.toolsTokens)}`)
  }

  const blockOfSeq = new Map()
  ranges.forEach((range, index) => {
    for (let at = range.start; at <= range.end; at += 1) blockOfSeq.set(view[at].seq, index + 1)
  })
  const big = [...live].sort((a, b) => tokens(b) - tokens(a)).slice(0, top)
  if (big.length > 0) {
    lines.push(
      'big: ' +
        big
          .map(item => {
            const block = blockOfSeq.get(item.seq)
            return `${item.seq}:${String(item.role)[0]}:${short(tokens(item))}${block === undefined ? '' : `@#${block}`}`
          })
          .join(' ')
    )
  }

  for (const [index, range] of ranges.entries()) {
    const blockItems = view.slice(range.start, range.end + 1)
    const seqs = blockItems.map(item => item.seq)
    const span = seqs.length === 1 ? `${seqs[0]}` : `${seqs[0]}-${seqs[seqs.length - 1]}`
    const size = blockItems.reduce((total, item) => total + tokens(item), 0)
    const text = blockItems
      .map(item =>
        String(item.text ?? '')
          .replace(/\s+/g, ' ')
          .trim()
      )
      .join(' ')
      .trim()
    const tail =
      text.length === 0 ? '' : ' ' + [...text].slice(0, preview).join('') + ([...text].length > preview ? '…' : '')
    lines.push(`#${index + 1} ${span} ${short(size)}${range.meter ? ' meter' : ''}${tail}`)
  }

  const users = view.filter(item => item.role === 'user' && !isMeterItem(item))
  if (users.length > 0) {
    lines.push(
      'user: ' +
        users
          .slice(0, top)
          .map(item => `${item.seq}:${short(tokens(item))}`)
          .join(' ') +
        (users.length > top ? ` +${users.length - top}` : '')
    )
  }
  return lines.join('\n')
}
