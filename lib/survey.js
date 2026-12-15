/**
 * The survey table: the block map the model reads before it folds.
 *
 * Block numbers are positions, so they stay legal endpoints after an edit; every number in the table
 * is priced through `withPrices`, the same function the mirror uses, so the survey and the file
 * cannot disagree about what an item costs.
 *
 * The table is the whole payload of a `survey` call, so it carries each fact once: sizes and roles in
 * the summary lines, one line per block with its markers and a short preview. A ranking line
 * (`big:`) and seq listings (`user:` / `note:`) repeated numbers the block table already prints,
 * and a 50-character preview per block was ~80% of the output on a 52-block surface.
 *
 * @module lib/survey
 */
import { DEFAULTS } from './options.js'
import {
  blockIsEmpty,
  blockRanges,
  buildItems,
  instructionAuthority,
  isReminderItem,
  isUserUtterance,
  short,
  tailHint,
  tokensOf,
  withPrices
} from './surface.js'

/**
 * Render the block table plus the size summary `survey` prints. Mirrors `block_map`/`survey` from the
 * former Python helper: block numbers are positions, so they stay legal endpoints after any edit.
 * @param preview - characters one block's collapsed text keeps; identity is at the head, and the
 *   block line already carries the role and the size.
 */
export function renderSurvey({ session, state, options = DEFAULTS, preview = 24 }) {
  const view = withPrices(buildItems(session, options.maxItemChars ?? 0), state.reminder)
  const ranges = blockRanges(view)
  // The instruction snapshot in force: one block, named by a mark so the model does not have to
  // discover the refusal that guards it.
  const authority = instructionAuthority(view)
  const tokens = item => tokensOf(item)
  const live = view.filter(item => !isReminderItem(item))
  const lines = []
  // `items=` counts surface items with reminder lines removed, while block numbers include them, so the
  // two numbers differ and a model that reads `items=` as the block count folds one block too far and
  // pays a refusal. `blocks=` is the number the block table is numbered against.
  const reminders = view.filter(isReminderItem)
  const reminderNote =
    reminders.length === 0
      ? ''
      : ` reminders=${reminders.length} (${short(reminders.reduce((total, item) => total + tokens(item), 0))}, not foldable)`
  lines.push(
    `items=${live.length} blocks=${ranges.length} tok=${short(live.reduce((total, item) => total + tokens(item), 0))}${reminderNote}`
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
  if (state?.surface?.lastStepInput > 0) lines.push(`request=${short(state.surface.lastStepInput)}`)
  // The size the trigger fired at and the target the fold should reach: the reminder line names the
  // trigger and nothing else, so a curating step reads both numbers here.
  const measured = state?.reminder?.tokens ?? 0
  const target = state?.reminder?.verdict?.aim
  if (measured > 0) {
    lines.push(`context=${short(measured)}${typeof target === 'number' && target > 0 ? ` aim=${short(target)}` : ''}`)
  }
  // The part no edit can reach, priced by the harness rather than by subtracting an estimate from the
  // request: the model needs it to see why `tok=` (foldable) is smaller than `request=`.
  const fixed = state?.reminder?.breakdown
  if (fixed !== null && fixed !== undefined) {
    lines.push(`fixed=system ${short(fixed.systemTokens)} + tools ${short(fixed.toolsTokens)}`)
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
    // A plugin note is editable history, not a user utterance, so a block that is one note is marked
    // `note` instead of `user`: a note that looked like a real message would read as unfolded-by-rule
    // evidence the model is not allowed to fold. The mark replaces a `note:` listing and a separate
    // `user:` listing, which re-printed seqs and sizes the block line already carries.
    const note =
      blockItems.length === 1 &&
      blockItems[0].role === 'user' &&
      range.reminder !== true &&
      !isUserUtterance(blockItems[0])
    const user = range.reminder !== true && !note && blockItems.some(isUserUtterance)
    // The snapshot in force is neither folded nor rewritten: a later snapshot supersedes it, so the
    // mark says why the block is off limits. Older snapshots are marked `note` and retired by
    // `planEdits` without being asked.
    const instructions = blockItems.some(item => item.seq === authority)
    const mark = range.reminder ? ' reminder' : instructions ? ' instructions' : note ? ' note' : user ? ' user' : ''
    const empty = blockIsEmpty(blockItems) ? ' empty' : ''
    lines.push(`#${index + 1} ${span} ${short(size)}${mark}${empty}${tail}`)
  }
  // The fold spans, last so the table above them is contiguous. The reminder line prints the same field, but a
  // compression the user asked for arrives with no reminder line, and a model that has to derive the runs from
  // the table re-checks its own arithmetic before applying. The survey is where it already reads.
  const hint = tailHint(view)
  if (hint !== '') lines.push(hint)
  return lines.join('\n')
}
