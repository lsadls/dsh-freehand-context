/**
 * The human `/fhcxt` slash command: runs the full-context auxiliary fold directly from the command
 * registry's handler, so no main-model turn is opened and no main-model context is sent.
 *
 * @module lib/command
 */
export function createCurateCommand({ options, stateFor, curateFull }) {
  const running = new Set()
  return {
    name: options.curateCommand,
    description: 'Compress context now with the auxiliary model (fhcxt full-context fold)',
    async handler(invocation) {
      if (invocation.rawInput?.trim()) {
        return { kind: 'error', text: `Usage: /${options.curateCommand} (no arguments)` }
      }
      const agent = invocation.agent
      if (!agent?.session) return { kind: 'error', text: 'fhcxt compression needs an active session' }
      const session = agent.session
      if (running.has(session)) {
        return { kind: 'error', text: 'fhcxt compression is already running for this session' }
      }
      running.add(session)
      try {
        const result = await curateFull(session, stateFor(agent), invocation.signal)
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
