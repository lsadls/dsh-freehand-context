import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSurveyCommand } from '../lib/surveyCommand.js'
import { createFhcxtTool } from '../lib/tool.js'
import { createCuration } from '../lib/curation.js'
import { createMirror } from '../lib/mirror.js'
import { createState } from '../lib/state.js'
import { resolveOptions } from '../lib/options.js'
import { buildItems } from '../lib/surface.js'
import { isUserUtterance } from '../lib/surface.js'
import { createStepHook } from '../lib/step.js'

const setup = ({ foldable = true } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'fhcxt-scmd-'))
  const options = resolveOptions({}, () => {})
  const base = foldable
    ? [
        { seq: 1, role: 'user', text: 'keep request', source: { kind: 'user' } },
        { seq: 2, role: 'assistant', text: 'checking', toolCalls: [{ id: 'c1', name: 'bash', arguments: '{}' }] },
        { seq: 3, role: 'tool', callId: 'c1', text: 'output' },
        { seq: 4, role: 'assistant', text: 'result summary' }
      ]
    : [{ seq: 1, role: 'user', text: 'only user turn', source: { kind: 'user' } }]
  const events = base.map(item => ({
    seq: item.seq,
    type: item.role === 'tool' ? 'tool/result' : item.role === 'assistant' ? 'assistant/message' : 'user/message',
    data: { message: { ...item, content: [{ type: 'text', text: item.text }] } }
  }))
  const bySeq = new Map(events.map(event => [event.seq, event]))
  const nodes = base.map(item => String(item.seq))
  let next = 10
  const session = {
    id: 's1',
    get seq() {
      return next
    },
    surface: { nodes },
    eventAt: seq => bySeq.get(Number(seq)),
    readEvents: async () => events,
    deriveEventMessage: event => event.data?.message,
    append(type, data, opts = {}) {
      const seq = next++
      const message = { ...data, seq }
      const event = { seq, type, data: { message } }
      events.push(event)
      bySeq.set(seq, event)
      if (opts.surfaceOp === 'append') nodes.push(String(seq))
      else if (opts.surfaceOp?.op === 'replace') {
        const from = nodes.findIndex(n => Number(n) === opts.surfaceOp.startSeq)
        const to = nodes.findIndex(n => Number(n) === opts.surfaceOp.endSeq)
        nodes.splice(from, to - from + 1, String(seq))
      }
      return event
    }
  }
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
  const definition = createSurveyCommand({ options, stateFor: () => state })
  const tool = createFhcxtTool({ stateFor: () => state, adopt, options })
  return { definition, tool, session, state }
}

test('/fhcxt surveys in the handler and queues a main-model apply prompt that still resolves', async () => {
  const { definition, tool, session, state } = setup()
  const queued = []
  const agent = {
    session,
    status: 'idle',
    followup(message) {
      queued.push(message)
      session.append('user/message', message, { surfaceOp: 'append' })
    }
  }
  const result = definition.handler({ rawInput: '', agent })
  assert.equal(result.kind, 'success')
  assert.equal(state.table.owed(), true, 'deliverSurvey armed the table gate in the handler')
  assert.equal(queued.length, 1)
  assert.equal(queued[0].role, 'user')
  assert.equal(queued[0].source.kind, 'fhcxt-command')
  const promptText = queued[0].content[0].text
  assert.match(promptText, /hint:folds=/)

  const items = buildItems(session, 0)
  assert.ok(
    !isUserUtterance(items.at(-1)),
    'queued prompt is not a real user utterance so it can fold and never hijacks lastUtterance'
  )

  const hintLine = promptText.split('\n').find(line => line.startsWith('hint:folds='))
  const folds = JSON.parse(hintLine.slice('hint:folds='.length)).map(([from, to]) => [from, to, 'folded result'])
  const applied = await tool.execute({ action: 'apply', folds }, { agent })
  assert.equal(applied.ok, true, applied.rendered)
  assert.ok(buildItems(session, 0).some(item => item.text.includes('folded result')))
  assert.match(applied.rendered, /Continue user's last request: keep request/)
  assert.ok(!applied.rendered.includes("Continue user's last request: The plugin already ran"))
})

test('the step right after /fhcxt suppresses a duplicate pre-step survey table even when over budget', async () => {
  const { definition, session, state } = setup()
  const agent = {
    session,
    status: 'idle',
    followup(message) {
      session.append('user/message', message, { surfaceOp: 'append' })
    }
  }
  const result = definition.handler({ rawInput: '', agent })
  assert.equal(result.kind, 'success')

  state.survey.tokens = 999999
  const hook = createStepHook({
    options: { ...stateOptions(), curateAtContext: 100, curateSinceEdit: 0 },
    debugOn: false,
    debug: () => {},
    stateFor: () => state,
    write: () => {},
    adopt: async () => ({ ok: true }),
    curate: async () => ({}),
    registerFhcxt: () => {}
  })
  const decision = { kind: 'ok', messages: [] }
  await hook({ agent, turn: 1, step: 1 }, async () => decision)
  const injected = buildItems(session, 0).filter(item => item.text.startsWith('Call fhcxt apply'))
  assert.equal(injected.length, 0, 'no second survey table injected on the follow-up turn step 1')
  assert.equal(state.table.owed(), false, 'turnStarted released the gate and no table re-armed it')
})

function stateOptions() {
  return resolveOptions({}, () => {})
}

test('/fhcxt refuses busy/invalid invocations and skips waking the model when nothing folds', () => {
  const { definition, session, state } = setup()
  const queued = []
  const agent = { session, status: 'idle', followup: m => queued.push(m) }
  assert.equal(definition.handler({ rawInput: '', agent: null }).kind, 'error')
  assert.equal(definition.handler({ rawInput: 'x', agent }).kind, 'error')
  assert.equal(definition.handler({ rawInput: '', agent: { ...agent, status: 'running' } }).kind, 'error')
  assert.equal(queued.length, 0)

  const bare = setup({ foldable: false })
  const bareQueued = []
  const bareResult = bare.definition.handler({
    rawInput: '',
    agent: { session: bare.session, status: 'idle', followup: m => bareQueued.push(m) }
  })
  assert.equal(bareResult.kind, 'success')
  assert.match(bareResult.text, /no foldable/)
  assert.equal(bareQueued.length, 0)
  assert.equal(bare.state.table.owed(), false)
})
