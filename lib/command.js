/**
 * The human `/fhcxt-aux` slash command: runs the full-context fhcxt tool loop directly from the command
 * registry's handler, so no main-model turn is opened and no main-model context is sent.
 *
 * @module lib/command
 */
export function createCurateCommand({ options, stateFor, curateFull }) {
  const running = new Set()
  return {
    name: options.curateCommand,
    description: 'Compress context with fhcxt via the auxiliary-model (or an explicit provider/model)',
    async handler(invocation) {
      const modelSpec = invocation.rawInput?.trim() ?? ''
      const agent = invocation.agent
      if (!agent?.session) return { kind: 'error', text: 'fhcxt compression needs an active session' }
      if (agent.status === 'running') {
        return {
          kind: 'error',
          text: 'fhcxt compression is unavailable while the agent is running a turn; retry when idle'
        }
      }
      const session = agent.session
      if (running.has(session)) {
        return { kind: 'error', text: 'fhcxt compression is already running for this session' }
      }
      running.add(session)
      try {
        const result = await curateFull(session, stateFor(agent), invocation.signal, modelSpec, agent)
        if (result.rejected !== undefined) {
          return { kind: 'error', text: `fhcxt compression not applied: ${result.rejected}` }
        }
        return { kind: 'success', text: result.text }
      } catch (error) {
        return { kind: 'error', text: `fhcxt compression failed (${error?.message ?? error})` }
      } finally {
        running.delete(session)
      }
    }
  }
}
