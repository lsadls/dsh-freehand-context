/**
 * One session's curation state, in four facets.
 *
 * The split is the interface. `surface` is the mirror: the items last written to the file and the
 * exact text this session wrote, which is what tells an edit from a re-read. `survey` is every number
 * the survey line is computed from, including the baseline the growth trigger is measured against.
 * `status` is the one line the next survey line may carry, and it owns the rule that keeps a refusal from
 * being announced every step. `gate` is the obligation a delivered survey table creates: until an
 * `apply` lands, every other tool call is refused, and the refusal carries the hint the model needs.
 *
 * A caller reads the facet it needs and nothing else: the survey renderer never touches `surface`, the
 * commit path never touches `survey`. That is what keeps a field rename local.
 *
 * @module lib/state
 */
import { foldRanges } from './curation.js'
import { REFUSAL_STATUS } from './surveyText.js'
import { grouped, short } from './surface.js'

/**
 * Build the state for one session.
 * @param path - resolved context file path.
 * @param workspace - directory body paths in a summary are checked against.
 * @param tokenMeter - the host's `tokenMeter` service, or null.
 * @param sessionProjections - the host's projections service, or null.
 * @param seq - the session's current log length.
 * @returns the session state.
 */
export function createState({ path, workspace, tokenMeter, sessionProjections, seq }) {
  return {
    path,
    workspace,
    tokenMeter,
    sessionProjections,
    surface: {
      /** Items as last written to the mirror; null before the first write. */
      view: null,
      /** The exact file text this session wrote. `raw !== written` is an edit by the model. */
      written: null,
      /** The last text `adopt()` refused, so the same file is not re-adopted every step. */
      blocked: null,
      /** Provider usage has been scanned up to this seq. */
      scannedSeq: seq,
      /**
       * Provider-reported size of the most recent request: inputTokens + cacheReadTokens +
       * cacheWriteTokens (the three counts are disjoint). Used for the survey's `context` figure;
       * density heuristics undercount CJK/path/JSON-heavy surfaces by 1.5x or more.
       */
      lastStepInput: 0
    },
    survey: {
      /** Context size in tokens for this step's survey line; null before the first step. */
      tokens: null,
      /** True when `tokens` is a character heuristic rather than a provider or harness measurement. */
      estimated: false,
      /** Survey lines rendered so far; a turn-local `step` restarts at 1, this does not. */
      steps: 0,
      /** Verdict of this step's first rendering, reused when delegation forces a second one. */
      verdict: null,
      /** Context size and survey step at which the absolute threshold last fired. */
      naggedAt: null,
      naggedStep: null,
      /** Size measured at the last curation (or the first request); null before that. */
      baselineTokens: null,
      /** Set after an edit: the next `lastStepInput` still describes the pre-edit request. */
      baselineStale: false,
      /** Tool-output tokens at the last edit; `curateHints` turns the delta into `growth only:`. */
      toolTokensBaseline: null,
      /** Per-seq prices from the harness projections; null until measured. */
      nodes: null,
      /** The system/tools/message split from the harness projections; null until measured. */
      breakdown: null
    },
    status: {
      text: null,
      fresh: false,
      /** The last refusal announced, so the same one is not repeated every step. */
      refusal: null,
      /**
       * The pending edit report; `resolveEdit` turns it into a status line, or records the measured
       * size silently for a tool `apply`, whose reply already carried the pair.
       */
      edit: null,
      /** What the plugin did about a survey it issued, so the model never folds the same step twice. */
      delegation: null,
      /** One line of attribution is enough: the file already records what was folded. */
      announced: false,
      /** Committed edits this session. */
      count: 0,
      /** Publish a status line for this step. */
      set(text, fresh = true) {
        this.text = text
        this.fresh = fresh
      },
      /**
       * The status line the survey line should carry, or null. A refusal the model has already read is not
       * worth a survey line per step: the model repeating its own attempt reads an unchanging line as
       * housekeeping.
       */
      line() {
        if (this.text === null || this.fresh !== true) return null
        const refusal = REFUSAL_STATUS.test(this.text)
        if (refusal && this.text === this.refusal) return null
        if (refusal) this.refusal = this.text
        return `fhcxt status: ${this.text}`
      },
      /** Record the edit whose `after` size the next usage report will supply. */
      awaitEdit(edit) {
        this.edit = { ...edit, after: null }
      },
      /**
       * Turn the pending edit report into a status line once the edited surface has been measured, or
       * null when there is nothing to resolve. A silent delegated fold resolves to `{ text: null }`: the
       * model was deliberately not told about it, so no size line is published, but the file still needs
       * rewriting with the measured usage. The invariant that an edit is announced once, with its real
       * size, lives here rather than in the caller that happens to observe the size.
       * A tool `apply` resolves to `{ text: null }` too: its reply already carries the change count and
       * the `before -> after` pair, so a survey line repeating them would be a second copy.
       * @param size - provider-reported tokens of the request carrying the edited surface.
       * @returns `{ text }` where text may be null, or null when no edit awaits a report.
       */
      resolveEdit(size) {
        const edit = this.edit
        if (edit === null || edit.after !== null) return null
        this.edit = { ...edit, after: size }
        if (edit.origin === 'delegated' && edit.announce !== true) return { text: null }
        if (edit.origin === 'tool') return { text: null }
        const verb =
          edit.origin === 'delegated'
            ? `curate delegation applied: ${edit.changes} change${edit.changes === 1 ? '' : 's'} folded into ${foldRanges(edit.folds)}`
            : `context edit applied: ${edit.changes} change${edit.changes === 1 ? '' : 's'}`
        this.set(`${verb}, ${grouped(edit.before)} -> ${grouped(size)} context tokens.`)
        return { text: this.text }
      },
      /** This step has rendered its survey line; the next one announces only something new. */
      endStep() {
        this.fresh = false
      },
      /** A real change clears the refusal memo, so the same text is announced again if it recurs. */
      reset() {
        this.refusal = null
      }
    },
    /** Fold index read from the session log for `recall`; keyed by the log length it was built at. */
    recall: null,
    /**
     * Set by a committed apply and cleared by `survey`: the folded spans and the table size they left,
     * so a second apply can be refused (its numbers point at moved blocks) and told how far each span
     * shifted the numbering. `null` means no fold since the last table read. The rule that writes and
     * reads it lives in `lib/blocks.js` (`recordFoldedTable`, `clearFoldedTable`, `foldedTableRefusal`).
     */
    foldedTable: null,
    gate: {
      /**
       * The survey table the model was handed and has not folded yet: `{ blocks, tokens }`, or null.
       * A table with no fold span arms nothing — there would be no `apply` to release it with, and the
       * model would be refused every tool for the rest of the turn.
       */
      armed: null,
      arm(size) {
        this.armed = { blocks: size?.blocks ?? 0, tokens: size?.tokens ?? 0 }
      },
      release() {
        this.armed = null
      },
      /**
       * The refusal for one call, or null when it may run. While the gate is armed every tool but
       * `fhcxt` is refused: the table is the one input a fold needs, and a step spent on another tool
       * pays another cache break for a table that goes stale meanwhile. `fhcxt` itself always passes —
       * a refused `apply` (stale numbers, a protected span) answers with `run fhcxt survey before
       * retrying`, and blocking that survey too would leave no legal call at all. The size is in the
       * refusal so a retry does not spend a `survey` on learning it.
       * @param name - the tool name the model called.
       * @param args - its parsed arguments.
       */
      refusal(name, args) {
        if (this.armed === null) return null
        if (name === 'fhcxt') return null
        const size = `${this.armed.blocks} blocks, ${short(this.armed.tokens)} tok`
        return `only fhcxt may run after the survey table (${size}): call fhcxt with action="apply" and the hint:folds entries; ${name} is refused until the fold lands`
      }
    }
  }
}
