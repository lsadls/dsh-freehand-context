/**
 * The survey table's lifecycle: the obligation a delivered table creates, the renumbering guard a
 * committed fold leaves behind, and the delivery that produces both.
 *
 * The rules used to be four field writes spread over the pre-step hook, the tool, the commit seam and
 * `blocks.js`: a delivered table cleared the guard and armed the gate, a committed fold recorded the
 * guard and released the gate, a committed file edit cleared the guard again, and a new turn released
 * the gate. This module is the one owner of that state; a caller says which event happened and asks
 * whether an `apply` or another tool is refused, and never touches a boolean.
 *
 * `deliverSurvey` is the single delivery: it builds the view and the block table once, renders the
 * table, and records the delivery in the same step, so the injected and the called table cannot differ
 * on whether they arm the gate (a table with no fold span arms nothing — there would be no `apply` to
 * release it with).
 *
 * @module lib/table
 */
import { blocks, tailHint } from './blocks.js'
import { renderSurveyLines } from './survey.js'
import { buildItems } from './surface.js'

/**
 * Build the table lifecycle for one session.
 * @returns the lifecycle: `delivered`, `foldCommitted`, `surfaceReplaced`, `turnStarted`, `owed`,
 *   `staleRefusal`, `toolRefusal`.
 */
export function createSurveyTable() {
  let armed = false
  let renumbered = false
  let skipNextStep = false
  return {
    /**
     * A survey table was handed to the model — injected or printed by the tool. The numbers it carries
     * are the current table, so the renumbering guard a committed fold left is cleared: the first
     * `apply` against this table must not be refused as a shift no fold against it ever made. The gate
     * arms only when the table names a fold span.
     * @param hasFoldSpan - whether the table carries a `hint:folds=` line.
     */
    delivered(hasFoldSpan) {
      renumbered = false
      armed = hasFoldSpan === true
    },
    /**
     * A fold committed: the table is renumbered (every block below the first folded one moved up), and
     * the fold the delivered table asked for has landed, so the gate opens again.
     */
    foldCommitted() {
      renumbered = true
      armed = false
    },
    /**
     * The surface was replaced without a table being read (a file edit or a delegated fold): the guard
     * blames the previous `apply`, so an edit that renumbers the table just the same clears it, or the
     * next apply is refused for a shift that no longer describes the surface it resolves against.
     */
    surfaceReplaced() {
      renumbered = false
    },
    /** A new turn: the last table's request for a fold is no longer the only thing the model may do. */
    turnStarted() {
      armed = false
    },
    /** `/fhcxt` carries the table in its follow-up: suppress the pre-step survey injection once. */
    skipNextStep() {
      skipNextStep = true
    },
    /** Consume the one-shot pre-step survey suppression left by `skipNextStep()`. */
    consumeStepSkip() {
      const value = skipNextStep
      skipNextStep = false
      return value
    },
    /** True while the model owes the `apply` the delivered table asked for. */
    owed() {
      return armed
    },
    /**
     * The refusal an `apply` gets while a committed fold's numbers are stale: a fold replaces a run of
     * blocks with one note, so every block below it moves up and the numbers a second call carries were
     * resolved against the table the first call already shortened. The text names only the way out.
     * @returns the reason to refuse, or null when no fold renumbered the table since the last read.
     */
    staleRefusal() {
      return renumbered ? 'run fhcxt survey before retrying' : null
    },
    /**
     * The refusal for one tool call, or null when it may run. While the gate is armed every tool but
     * `fhcxt` is refused: the table is the one input a fold needs, and a step spent on another tool
     * pays another cache break for a table that goes stale meanwhile. `fhcxt` itself always passes —
     * a refused `apply` (stale numbers, a protected span) answers with `run fhcxt survey before
     * retrying`, and blocking that survey too would leave no legal call at all. One line: the table
     * the model already holds is everything the call needs.
     * @param name - the tool name the model called.
     */
    toolRefusal(name) {
      if (!armed) return null
      if (name === 'fhcxt') return null
      return 'only fhcxt may run: call fhcxt apply with the hint:folds entries'
    }
  }
}

/**
 * Render the current survey table and record the delivery: the one path a table reaches the model by,
 * whether the pre-step hook injects it or the `survey` action prints it.
 *
 * The view and the block table are built once and used for both the rendering and the fold-span
 * decision, so the gate's arming can never disagree with the `hint:` line the model reads.
 * @param session - session whose surface is read.
 * @param state - session state; `state.table` receives the delivery.
 * @param options - resolved plugin options (`maxItemChars`).
 * @returns the rendered table, `hint:folds=` line included when the surface has a foldable block.
 */
export function deliverSurvey({ session, state, options }) {
  const view = buildItems(session, options.maxItemChars ?? 0)
  const table = blocks(view)
  const rendered = renderSurveyLines({ view, table, state })
  state.table.delivered(tailHint(view, table) !== '')
  return rendered
}
