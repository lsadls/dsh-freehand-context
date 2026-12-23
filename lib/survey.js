/**
 * The survey table: the block map the model reads before it folds.
 *
 * Block numbers are positions, so they stay legal endpoints after an edit; every number in the table
 * is priced through `withPrices`, the same function the mirror uses, so the survey and the file
 * cannot disagree about what an item costs.
 *
 * The table is the whole payload of a `survey` call, so it carries each fact once: the size line
 * (`request=` or `context=`, with `aim=`), one line per block with its markers and a short preview,
 * and the `hint:` spans. Counts no fold decision reads — `blocks=`, `tok=`, the survey count, the
 * per-role split, `fixed=` and each block's own size — are not printed: the block lines and the hint
 * are what a fold is chosen from, so those numbers rode on every survey and changed nothing. A ranking line
 * (`big:`) and seq listings (`user:` / `summary:`) repeated numbers the block table already prints,
 * and a 50-character preview per block was ~80% of the output on a 52-block surface.
 *
 * @module lib/survey
 */
import { DEFAULTS } from './options.js'
import { blocks, tailHint } from './blocks.js'
import { buildItems, isPluginNote, short } from './surface.js'

/**
 * Render the block table `survey` prints: the size line, one line per block, and the `hint:`.
 * Mirrors `block_map`/`survey` from the former Python helper: block numbers are positions, so they
 * stay legal endpoints after any edit.
 * @param preview - characters one block's collapsed text keeps; identity is at the head, and the
 *   block line already carries the role.
 */
export function renderSurvey({ session, state, options = DEFAULTS, preview = 24 }) {
  const view = buildItems(session, options.maxItemChars ?? 0)
  return renderSurveyLines({ view, table: blocks(view), state, preview })
}

/**
 * Render the table from a view and its block table a caller already built: the delivery
 * (`lib/table.js`) uses this so the `hint:` line the model reads and the gate's arming cannot
 * disagree, and no caller parses the rendered text to find out whether the table has a fold span.
 * @param view - surface items.
 * @param table - `blocks(view)`.
 * @param state - session state; read for the size line and the aim.
 * @param preview - characters one block's collapsed text keeps.
 * @returns the rendered table.
 */
export function renderSurveyLines({ view, table, state, preview = 24 }) {
  const lines = []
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

  for (const block of table) {
    const span = block.seqs.length === 1 ? `${block.seqs[0]}` : `${block.seqs[0]}-${block.seqs[block.seqs.length - 1]}`
    // A plugin note is editable history, not a user utterance, so a block that is one note is marked
    // `summary` instead of `user`: a note that looked like a real message would read as unfolded-by-rule
    // evidence the model is not allowed to fold. The mark replaces a `summary:` listing and a separate
    // `user:` listing, which re-printed seqs the block line already carries.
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
    lines.push(`#${block.number} ${span}${mark}${empty}${tail}`)
  }
  // The folds argument `apply` takes, last so the table above it is contiguous: pasting it needs no
  // boundary derived from the table, which is the arithmetic a model used to re-check before applying.
  const hint = tailHint(view, table)
  if (hint !== '') lines.push(hint)
  return lines.join('\n')
}
