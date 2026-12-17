/**
 * The pre-step hook: adopt a mirror edit, re-mirror the surface, measure the request, and append the
 * survey line — trigger, status and the survey table — when the step has something to say.
 *
 * The hook owns the step's sequence, not the rules it applies: `adopt()` in `lib/curation.js` commits,
 * `lib/mirror.js` writes the file, `lib/surveyText.js` decides the trigger, the status facet in
 * `lib/state.js` resolves the pending edit report, and `lib/delegate.js` runs the auxiliary fold. It is
 * a module of its own so the step can be driven at this interface instead of through the plugin's
 * listener wiring.
 *
 * @module lib/step
 */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { blocks, clearFoldedTable, tailHint } from './blocks.js'
import { measure, record, scanUsage } from './curation.js'
import { commitPlan, planEdits } from './plan.js'
import { surveyText } from './surveyText.js'
import { SURVEY_HEAD, buildItems, isSurveyItem, short } from './surface.js'
import { renderSurvey } from './survey.js'

/**
 * Build the pre-step handler for one plugin instance.
 * @param deps - `options`, `debugOn`, `debug`, `stateFor(agent)`, `write(state, items)`,
 *   `adopt(session, state, raw, origin, folds)`, `curate(session, state)` and `registerFhcxt()`.
 * @returns the `agent/pre-step` listener body.
 */
export function createStepHook({ options, debugOn, debug, stateFor, write, adopt, curate, registerFhcxt }) {
  return async (payload, next) => {
    const { agent, turn, step } = payload
    const session = agent.session
    // The tools service may come up after this plugin mounted (or after a reload): the first step
    // of an existing agent is another chance to register, and the attempt is idempotent.
    registerFhcxt()
    const state = stateFor(agent)
    // A new turn is a new request from the user: the fold the last table asked for is no longer the
    // only thing the model may do, so the gate a delivered table armed is released here.
    if (step === 1) state.gate.release()

    // The model may have edited the file during its last tool call: adopt it before this request.
    let raw = null
    try {
      raw = readFileSync(state.path, 'utf8')
    } catch {
      raw = null
    }
    // Adopt only a file this session wrote: a workspace can hold more than one session, and another
    // session's file must not be read as an edit of this one's context.
    if (state.surface.written !== null && raw !== null && raw !== state.surface.written && raw !== state.blocked) {
      await adopt(session, state, raw)
    }

    // A survey line is the plugin's own and is re-injected every step, so the copies already on the
    // surface are retired here, before a fresh table is rendered: left to `apply`, an ignored trigger
    // would pile up one full survey table per firing step. `planEdits` owns the retirement (the same
    // rule `apply` runs); only its survey ranges are committed, so a superseded snapshot still waits
    // for the edit the model asked for.
    const retireSurveys = () => {
      // A delivered table is the model's working copy until its `apply` lands; the gate still
      // refuses every other tool. Retiring it here would take the block numbers away while the
      // model owes the call, so a rejected `apply` had no table to fix its numbers from.
      if (state.gate.armed) return
      const view = buildItems(session, options.maxItemChars)
      if (!view.some(isSurveyItem)) return
      const document = { items: view.map(item => ({ seq: item.seq })) }
      const plan = planEdits({ view, document, knownSeqs: new Set(view.map(item => item.seq)) })
      if (plan.reject !== undefined) return
      const ranges = plan.ranges.filter(range => range.auto === 'survey')
      if (ranges.length === 0) return
      commitPlan(session, { edits: [], ranges, adds: [] })
      // The retirement renumbers every block below it, so a guard describing the old table is stale.
      clearFoldedTable(state)
      debug(`retired ${ranges.length} survey line(s)`)
    }
    retireSurveys()

    // Re-mirror the surface, but never over an edit we could not apply.
    const pristine = state.surface.written === null || raw === null || raw === state.surface.written
    if (pristine) {
      const items = buildItems(session, options.maxItemChars)
      if (state.surface.written === null || JSON.stringify(items) !== JSON.stringify(state.surface.view)) {
        write(state, items)
      }
    }

    const decision = await next()
    if (decision.kind === 'reject' || options.survey === false) return decision

    scanUsage(session, state)
    record(state, measure(session, state))
    // The first pre-step runs before the loop commits its system prompt and the question, so the
    // surface is empty there: the admitted messages are the only thing to count.
    const pendingChars = (decision.messages ?? []).reduce(
      (total, message) =>
        total +
        (Array.isArray(message.content) ? message.content : []).reduce(
          (chars, block) => chars + (block.type === 'text' ? block.text.length : 0),
          0
        ),
      0
    )
    if (pendingChars > 0) {
      const contextTokens = state.survey.tokens ?? 0
      record(state, {
        contextTokens: contextTokens + Math.ceil(pendingChars / 3.6),
        estimated: state.survey.estimated === true || contextTokens === 0
      })
    }
    if (state.survey.baselineTokens === null && state.surface.lastStepInput > 0) {
      // The first report after an edit still counts the request made *before* it. Adopting that size
      // would print a negative `since last edit` and would make `curateSinceEdit` climb back through
      // the whole compressed amount before it can fire. Skip it; the next report is the edited surface.
      if (state.survey.baselineStale) {
        state.survey.baselineStale = false
      } else {
        state.survey.baselineTokens = state.survey.tokens ?? 0
        // This report is the first one that measures the edited surface: `resolveEdit` turns the pending
        // `after` into the status line a file edit still needs (a tool `apply` already reported its own
        // pair, and a silent delegated fold stays silent), and either way the file is rewritten with the
        // measured usage.
        const resolved = state.status.resolveEdit(state.surface.lastStepInput)
        if (resolved !== null) {
          // The edit wrote a placeholder status; keep the file and the survey from disagreeing. Build
          // fresh: writing the stale `state.surface.view` back would make the file lag the surface, and the
          // next delegated plan would resolve its block numbers against that stale listing.
          write(state, buildItems(session, options.maxItemChars))
        }
      }
    }
    // While the gate is armed the model already holds the table it owes an apply for. Retiring the
    // line would take its block numbers away, and injecting a fresh table would stack a second copy
    // on the surface; leave both alone until the apply lands or a new turn releases the gate.
    if (state.gate.armed) {
      state.status.endStep()
      return decision
    }
    let text = surveyText({ state, options })
    if (debugOn) {
      const reasons = state.survey.verdict?.reasons ?? []
      debug(
        `survey: ${state.survey.tokens ?? '?'} tokens, ${reasons.length > 0 ? `trigger ${reasons.join('; ')}` : 'no trigger'}`
      )
    }
    // The survey asked for curation: do it here instead of asking the model to edit the file. The
    // request this step is about to send still carries the pre-edit surface, so the survey line reports
    // what happened rather than pretending the step already saw the shorter context.
    if (options.curateDelegation === true && text !== null && text.startsWith(SURVEY_HEAD)) {
      const delegated = await curate(session, state)
      debug(
        delegated.rejected !== undefined
          ? `delegate: not applied — ${delegated.rejected}`
          : `delegate: applied — ${delegated.status}`
      )
      if (delegated.rejected !== undefined) {
        state.status.delegation = { outcome: 'failed', reason: delegated.rejected }
        state.status.set(`curate delegation did not apply: ${delegated.rejected}`)
      } else {
        record(state, measure(session, state))
        // What the status line cannot carry: the plan was accepted, so the survey line reads
        // `delegated: folded in the background, the rest is yours` either way — but whether the fold
        // left the surface under the thresholds decides if the model still has to fold, and is the
        // number a threshold tune is judged by.
        const after = state.survey.tokens ?? 0
        debug(
          `delegate: applied — ${delegated.status ?? 'no status line'}; after fold ${after > 0 ? `${short(after)} tokens` : 'size unknown'} (absolute ${short(options.curateAtContext)}, growth ${short(options.curateSinceEdit)})${after > 0 && after > options.curateAtContext ? ', still over the absolute line' : ''}`
        )
      }
      text = surveyText({ state, options, reuse: true })
    }
    state.status.endStep()
    // Silence is the common case: only a step that must curate, or a status, produces a line.
    if (text === null) return decision
    // The survey the model would have had to ask for rides in the same injected message, right after the
    // trigger and the status: the trigger is the reason and the table is the evidence, so the step
    // that fires needs no `survey` round trip before it can fold. The whole block is still the plugin
    // speaking, still retired by `planEdits` once the model has read it, and still no fold endpoint.
    const survey = renderSurvey({ session, state, options })
    // A table handed to the model supersedes the numbers any earlier one carried, so the renumbering
    // guard left by a committed fold no longer describes what the model is reading. Without this the
    // first `apply` against a freshly injected table is refused as "the previous apply renumbered this
    // table" — with no apply against this table ever made.
    clearFoldedTable(state)
    const view = buildItems(session, options.maxItemChars)
    const table = blocks(view)
    // The gate arms only when the table has a fold span: with nothing to fold there would be no
    // `apply` to release it, and the model would be refused every tool for the rest of the turn.
    if (tailHint(view, table) !== '') state.gate.arm()
    // `text` is the trigger and the status, so the table follows them: the trigger stays first (it is
    // the reason) and the table is the evidence the call names.
    const body = `${text}\n${survey}`
    const message = {
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text: body }],
      source: { kind: 'fhcxt-survey', form: 'survey', summary: `fhcxt compress, turn ${turn} step ${step}` }
    }
    // Step 1 of a turn: the message being answered is not on the surface yet, so the survey rides with
    // the admitted messages and lands after it. Later steps: the tool results are already committed,
    // so appending keeps the survey last.
    if (step === 1 && decision.messages.length > 0) return { ...decision, messages: [...decision.messages, message] }
    session.append('user/message', message, { surfaceOp: 'append' })
    return decision
  }
}
