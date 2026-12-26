/**
 * The main-model `/fhcxt` slash command: runs `deliverSurvey` in the handler, then hands the table
 * to the main model in a follow-up user message so its first step is `fhcxt apply` — no extra
 * `survey` tool round and no auxiliary model call. Separate from `/fhcxt-aux` (`lib/command.js`).
 *
 * @module lib/surveyCommand
 */
import { randomUUID } from 'node:crypto'
import { deliverSurvey } from './table.js'

/**
 * Build the `/fhcxt` command definition.
 * @param deps - `options` and `stateFor(agent)`.
 */
export function createSurveyCommand({ options, stateFor }) {
  return {
    name: 'fhcxt',
    description: 'Survey context and have the main model apply folds with fhcxt',
    handler(invocation) {
      const agent = invocation.agent
      if (!agent?.session) return { kind: 'error', text: 'fhcxt needs an active session' }
      if ((invocation.rawInput ?? '').trim() !== '') {
        return { kind: 'error', text: 'Usage: /fhcxt (no arguments)' }
      }
      if (agent.status === 'running') {
        return { kind: 'error', text: 'fhcxt is unavailable while the agent is running a turn; retry when idle' }
      }
      if (typeof agent.followup !== 'function') {
        return { kind: 'error', text: 'fhcxt cannot start a main-model turn in this host' }
      }
      const session = agent.session
      const state = stateFor(agent)
      // deliverSurvey records the delivery on state.table (clearing any stale-number guard); the
      // rendered table is then carried verbatim in the follow-up so the model reads it even though
      // step 1 of the new turn releases the tool gate.
      const table = deliverSurvey({ session, state, options })
      if (!table.includes('hint:folds=')) {
        return { kind: 'success', text: 'Survey complete: no foldable block range in the current context.' }
      }
      agent.followup({
        id: randomUUID(),
        role: 'user',
        content: [
          {
            type: 'text',
            text: [
              'The plugin already ran fhcxt survey. Call fhcxt apply now with the folds below: paste the hint array, fill every "" with a conclusions-only summary, in one apply call with no second survey. After apply, continue the task.',
              table
            ].join('\n\n')
          }
        ],
        // Non-survey wording avoids isSurveyItem (prefix regex) and a non-'user' kind keeps
        // isUserUtterance false: this message must NOT be a protected user utterance, or it hijacks
        // `apply`'s `Continue user's last request:` anchor and can never itself be folded away.
        source: { kind: 'fhcxt-command' }
      })
      // The model is about to read THIS table on step 1; keep pre-step from injecting a second table
      // whose block numbers also count the follow-up message itself.
      state.table.skipNextStep()
      return { kind: 'success', text: 'Survey delivered; the main model will apply the folds.' }
    }
  }
}
