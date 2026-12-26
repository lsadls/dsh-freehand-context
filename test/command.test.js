/**
 * Behaviour tests for the manual `/fhcxt` slash command: full untruncated context goes to the
 * auxiliary model, only validated folds commit through `adopt()`, and the handler never opens a
 * main-model turn.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCurateCommand } from '../lib/command.js'
import { createDelegate } from '../lib/delegate.js'
import { createCuration } from '../lib/curation.js'
import { createState } from '../lib/state.js'
import { createMirror } from '../lib/mirror.js'
import { resolveOptions } from '../lib/options.js'
import { buildItems } from '../lib/surface.js'

const bigToolOutput = `FULL_BODY_START_${'x'.repeat(20000)}_FULL_BODY_END`
const callArgMarker = `ARG_MARKER_${'y'.repeat(500)}`

const items = [
  { seq: 1, role: 'user', text: 'keep this request' },
  { seq: 2, role: 'assistant', text: '', toolCalls: [{ id: 'c1', name: 'bash', arguments: callArgMarker }] },
  { seq: 3, role: 'tool', callId: 'c1', text: bigToolOutput },
  { seq: 4, role: 'assistant', text: 'finished step' }
]

const messageOf = item => {
  const content = []
  for (const toolCall of item.toolCalls ?? []) {
    content.push({ type: 'tool-call', id: toolCall.id, name: toolCall.name, arguments: toolCall.arguments })
  }
  if (typeof item.text === 'string' && item.text.length > 0) content.push({ type: 'text', text: item.text })
  const message = { role: item.role, content }
  if (item.role === 'tool') message.source = { callId: item.callId }
  return message
}

const mutableSession = source => {
  const events = source.map(item => ({
    seq: item.seq,
    type: item.role === 'tool' ? 'tool/result' : 'user/message',
    data: { message: messageOf(item) }
  }))
  const bySeq = new Map(events.map(event => [event.seq, event]))
  const nodes = source.map(item => String(item.seq))
  let next = 100
  return {
    id: 'sess-1',
    get seq() {
      return next
    },
    surface: { nodes },
    eventAt: seq => bySeq.get(Number(seq)),
    readEvents: async () => events,
    deriveEventMessage: event => event.data?.message ?? (event.data?.role ? event.data : undefined),
    append(type, data, options = {}) {
      const event = { seq: next, type, data, ...options }
      events.push(event)
      bySeq.set(next, event)
      if (options?.surfaceOp === 'append') nodes.push(String(next))
      else if (options?.surfaceOp?.op === 'replace') {
        const from = nodes.findIndex(node => Number(node) === Number(options.surfaceOp.startSeq))
        const to = nodes.findIndex(node => Number(node) === Number(options.surfaceOp.endSeq))
        if (from >= 0 && to >= from) nodes.splice(from, to - from + 1, String(next))
      }
      next += 1
      return event
    }
  }
}

const harness = ({ reply, llmStream }) => {
  const dir = mkdtempSync(join(tmpdir(), 'fhcxt-cmd-'))
  const options = resolveOptions(
    {
      maxItemChars: 50, // mirror cap must NOT clip what the command sends to the free model
      curateDelegationProvider: 'magpie',
      curateDelegationModel: 'group/free',
      curateDelegationTimeoutMs: 5000,
      commandTargetTokens: 3000,
      ...reply
    },
    () => {}
  )
  const session = mutableSession(items)
  const state = createState({
    path: join(dir, 'context.json'),
    workspace: dir,
    tokenMeter: null,
    sessionProjections: null,
    seq: session.seq
  })
  const { write } = createMirror({ debug: () => {} })
  const { adopt } = createCuration({
    options,
    debug: () => {},
    write,
    estimate: () => ({ contextTokens: 100 })
  })
  const calls = []
  const llm = {
    stream: llmStream
      ? llmStream
      : async function* (request) {
          calls.push(request)
          yield { type: 'text-delta', text: typeof reply === 'string' ? reply : JSON.stringify(reply) }
        }
  }
  const { curateFull } = createDelegate({ options, debug: () => {}, llmOf: () => llm, adopt })
  return { options, session, state, curateFull, calls }
}

test('curateFull sends full untruncated item text and tool-call arguments and commits via adopt', async () => {
  const h = harness({ reply: { folds: [{ from: 2, to: 2, summary: 'tool searched and found x' }] } })
  const result = await h.curateFull(h.session, h.state)
  assert.equal(result.rejected, undefined)
  assert.match(result.text, /fhcxt compressed 1 range\(s\)/)
  assert.equal(h.calls.length, 1)
  assert.equal(h.calls[0].provider, 'magpie')
  assert.equal(h.calls[0].model, 'group/free')
  const prompt = h.calls[0].messages[0].content[0].text
  assert.ok(prompt.includes(bigToolOutput), 'full 20k tool output reaches the auxiliary model')
  assert.ok(prompt.includes(callArgMarker), 'full tool call arguments reach the auxiliary model')
  assert.match(prompt, /3000 tokens/)
  assert.ok(!prompt.includes('[truncated in this file only'))
  const after = buildItems(h.session, 0)
  assert.ok(!after.some(item => item.text === bigToolOutput), 'folded tool output left the surface')
  assert.ok(after.some(item => item.text.includes('tool searched and found x')))
  assert.ok(
    after.some(item => item.text === 'keep this request'),
    'user message stays verbatim'
  )
})

test('a rejected plan leaves the surface untouched and reports the reason', async () => {
  const h = harness({ reply: { folds: [{ from: 1, to: 2, summary: 'crosses user' }] } })
  const before = h.session.surface.nodes.length
  const result = await h.curateFull(h.session, h.state)
  assert.ok(typeof result.rejected === 'string')
  assert.equal(h.session.surface.nodes.length, before)
})

test('command handler returns host success/error results and blocks concurrent runs', async () => {
  const h = harness({ reply: { folds: [{ from: 2, to: 2, summary: 'done' }] } })
  const definition = createCurateCommand({
    options: h.options,
    stateFor: () => h.state,
    curateFull: h.curateFull
  })
  assert.equal(definition.name, 'fhcxt')
  const bad = await definition.handler({ rawInput: 'extra', agent: { session: h.session } })
  assert.equal(bad.kind, 'error')
  const ok = await definition.handler({ rawInput: ' ', agent: { session: h.session } })
  assert.equal(ok.kind, 'success')

  let release
  const gate = new Promise(resolve => {
    release = resolve
  })
  let active = 0
  const slow = createCurateCommand({
    options: h.options,
    stateFor: () => h.state,
    curateFull: async () => {
      active += 1
      await gate
      return { rejected: 'stopped' }
    }
  })
  const agent = { session: {} }
  const first = slow.handler({ rawInput: '', agent })
  const second = await slow.handler({ rawInput: '', agent })
  assert.equal(second.kind, 'error')
  assert.match(second.text, /already running/)
  assert.equal(active, 1)
  release()
  await first
})

test('resolveOptions validates curateCommand and commandTargetTokens', () => {
  const warnings = []
  const options = resolveOptions({ curateCommand: 'Bad Name', commandTargetTokens: -1 }, m => warnings.push(m))
  assert.equal(options.curateCommand, 'fhcxt')
  assert.equal(options.commandTargetTokens, 4000)
  assert.equal(warnings.length, 2)
  assert.equal(resolveOptions({ curateCommand: '' }, () => {}).curateCommand, '')
})
