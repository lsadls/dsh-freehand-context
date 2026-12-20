/**
 * The survey table: the block map the model reads before it folds.
 *
 * Block numbers are positions, so they stay legal endpoints after an edit; every number in the table
 * is priced through `withPrices`, the same function the mirror uses, so the survey and the file
 * cannot disagree about what an item costs.
 *
 * The table is the whole payload of a `survey` call, so it carries each fact once: sizes and roles in
 * the summary lines, one line per block with its markers and a short preview. A ranking line
 * (`big:`) and seq listings (`user:` / `summary:`) repeated numbers the block table already prints,
 * and a 50-character preview per block was ~80% of the output on a 52-block surface.
 *
 * @module lib/survey
 */
import { DEFAULTS } from './options.js'
import { blocks, tailHint } from './blocks.js'
import { buildItems, isPluginNote, isSurveyItem, isUserUtterance, short, tokensOf, withPrices } from './surface.js'

/**
 * Render the block table plus the size summary `survey` prints. Mirrors `block_map`/`survey` from the
 * former Python helper: block numbers are positions, so they stay legal endpoints after any edit.
 * @param preview - characters one block's collapsed text keeps; identity is at the head, and the
 *   block line already carries the role and the size.
 */
export function renderSurvey({ session, state, options = DEFAULTS, preview = 24 }) {
  const view = withPrices(buildItems(session, options.maxItemChars ?? 0), state.survey)
  const table = blocks(view)
  const tokens = item => tokensOf(item)
  const live = view.filter(item => !isSurveyItem(item))
  const lines = []
  // `blocks=` is the number the table is numbered against and the only count a fold needs, so the item
  // count is not printed beside it: the two differ whenever a block holds a call and its results, and a
  // model reading the item count as the block count folded one block too far and paid a refusal. `tok=`
  // is the harness heuristic over the editable surface, the same pricing the block lines sum to.
  const surveys = view.filter(isSurveyItem)
  const surveyNote =
    surveys.length === 0
      ? ''
      : ` surveys=${surveys.length} (${short(surveys.reduce((total, item) => total + tokens(item), 0))})`
  lines.push(`blocks=${table.length} tok=${short(live.reduce((total, item) => total + tokens(item), 0))}${surveyNote}`)
  // `user` counts only the real utterances a fold must go around; every other user-role item is a
  // plugin note (a fold summary, a retired snapshot, the instructions in force) and is counted as
  // `summary` — the role split has one bucket per role plus `summary`, so the in-force instructions snapshot
  // folds into `summary` here although its block line is marked `instructions`. Counting both as `user`
  // read as 58 untouchable messages where 24 were the person's and 33 were the plugin's own summaries.
  const byRole = new Map()
  for (const item of live) {
    const key = item.role === 'user' && !isUserUtterance(item) ? 'summary' : item.role
    const slot = byRole.get(key) ?? [0, 0]
    slot[0] += 1
    slot[1] += tokens(item)
    byRole.set(key, slot)
  }
  if (byRole.size > 0) {
    lines.push(
      [...byRole]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([role, [count, size]]) => `${role}=${count}/${short(size)}`)
        .join(' | ')
    )
  }
  // One size line, not two: `state.survey.tokens` is the same provider figure plus a chars/3.6 guess at
  // the messages the step is about to admit, so printing both read as `request=27k` beside a larger
  // `context=28k` — a request bigger than itself. The provider's figure wins; the estimate stands in
  // only while the session has no usage yet. `aim` rides on whichever line prints: it was computed
  // from `state.survey.tokens`, so on a `request=` line it is the target for the estimate, not a
  // ratio of the printed provider figure.
  const measured = state?.survey?.tokens ?? 0
  const target = state?.survey?.verdict?.aim
  const aim = typeof target === 'number' && target > 0 ? ` aim=${short(target)}` : ''
  if (state?.surface?.lastStepInput > 0) lines.push(`request=${short(state.surface.lastStepInput)}${aim}`)
  else if (measured > 0) lines.push(`context=${short(measured)}${aim}`)
  // The part no edit can reach, priced by the harness rather than by subtracting an estimate from the
  // request. It is not an accounting identity with `tok=`: the gap also holds per-message overhead and
  // the heuristic's own undercount of ASCII, so the line states the fixed cost and claims nothing more.
  const fixed = state?.survey?.breakdown
  if (fixed !== null && fixed !== undefined) {
    lines.push(`fixed=system ${short(fixed.systemTokens)} + tools ${short(fixed.toolsTokens)}`)
  }

  for (const block of table) {
    const span = block.seqs.length === 1 ? `${block.seqs[0]}` : `${block.seqs[0]}-${block.seqs[block.seqs.length - 1]}`
    // A plugin note is editable history, not a user utterance, so a block that is one note is marked
    // `summary` instead of `user`: a note that looked like a real message would read as unfolded-by-rule
    // evidence the model is not allowed to fold. The mark replaces a `summary:` listing and a separate
    // `user:` listing, which re-printed seqs and sizes the block line already carries.
    const note = block.items.length === 1 && !block.survey && isPluginNote(block.items[0])
    const text = block.items
      .map(item => {
        const raw = String(item.text ?? '')
          .replace(/\s+/g, ' ')
          .trim()
        return note
          ? raw
              .replace(/^<summary>/, '')
              .replace(/<\/summary>$/, '')
              .trim()
          : raw
      })
      .join(' ')
      .trim()
    const tail =
      text.length === 0 ? '' : ' ' + [...text].slice(0, preview).join('') + ([...text].length > preview ? '…' : '')
    const user = !block.survey && !note && block.user
    // The snapshot in force is neither folded nor rewritten: a later snapshot supersedes it, so the
    // mark says why the block is off limits. Older snapshots are marked `summary` and retired by
    // `planEdits` without being asked.
    const mark = block.survey
      ? ' survey'
      : block.authority !== undefined
        ? ' instructions'
        : note
          ? ' summary'
          : user
            ? ' user'
            : ''
    const empty = block.empty ? ' empty' : ''
    lines.push(`#${block.number} ${span} ${short(block.tokens)}${mark}${empty}${tail}`)
  }
  // The folds argument `apply` takes, last so the table above it is contiguous: pasting it needs no
  // boundary derived from the table, which is the arithmetic a model used to re-check before applying.
  const hint = tailHint(view, table)
  if (hint !== '') lines.push(hint)
  return lines.join('\n')
}
