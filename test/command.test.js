/**
 * Behaviour tests for `/fhcxt`: the plugin runs a real `fhcxt survey`, hands the survey table plus the
 * full untruncated context and the `fhcxt` tool schema to the auxiliary model, and drives tool rounds
 * until a real `fhcxt apply` commits — without leaving a survey line or gate for the main model's next turn.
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
import { commitPlan } from '../lib/plan.js'
import { surveyText } from '../lib/surveyText.js'

const bigToolOutput = `FULL_BODY_START_${'x'.repeat(20000)}_FULL_BODY_END`
const callArgMarker = `ARG_MARKER_${'y'.repeat(500)}`

const items = [
  { seq: 1, role: 'user', text: 'keep this request' },
  {
    seq: 2,
    role: 'assistant',
    text: '',
    toolCalls: [{ id: 'c1', name: 'bash', arguments: callArgMarker }]
  },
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
  if (item.sourceKind !== undefined) message.source = { ...(message.source ?? {}), kind: item.sourceKind }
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
  const commitOne = (t, d, o) => {
    if (o?.surfaceOp?.op === 'replace') {
      const from = nodes.findIndex(node => Number(node) === Number(o.surfaceOp.startSeq))
      const to = nodes.findIndex(node => Number(node) === Number(o.surfaceOp.endSeq))
      if (session.failNextReplace || from < 0 || to < from) throw new Error('surface replacement refused')
    }
    const event = { seq: next, type: t, data: d, ...o }
    events.push(event)
    bySeq.set(next, event)
    if (o?.surfaceOp === 'append') nodes.push(String(next))
    else if (o?.surfaceOp?.op === 'replace') {
      const from = nodes.findIndex(node => Number(node) === Number(o.surfaceOp.startSeq))
      const to = nodes.findIndex(node => Number(node) === Number(o.surfaceOp.endSeq))
      nodes.splice(from, to - from + 1, String(next))
    }
    next += 1
    return event
  }
  const session = {
    id: 'sess-1',
    get seq() {
      return next
    },
    surface: { nodes },
    eventAt: seq => bySeq.get(Number(seq)),
    readEvents: async () => events,
    deriveEventMessage: event => event.data?.message ?? (event.data?.role ? event.data : undefined),
    failNextReplace: false,
    append(type, data, options = {}) {
      if (Array.isArray(type)) {
        // Mirror host session.append(inputs): validate the whole batch before
        // mutating the log, so a refused replace never leaves an orphan prune.
        const members = type.map(([t, d, o]) => ({ t, d, o: o ?? {} }))
        for (const { o } of members) {
          if (o.surfaceOp?.op !== 'replace') continue
          const from = nodes.findIndex(node => Number(node) === Number(o.surfaceOp.startSeq))
          const to = nodes.findIndex(node => Number(node) === Number(o.surfaceOp.endSeq))
          if (session.failNextReplace || from < 0 || to < from) throw new Error('surface replacement refused')
        }
        return members.map(({ t, d, o }) => commitOne(t, d, o))
      }
      return commitOne(type, data, options)
    }
  }
  return session
}

/** Emit one assistant turn's worth of stream chunks from `block-end` blocks, as adapters do. */
const streamOfBlocks = blocks =>
  async function* () {
    let index = 0
    for (const block of blocks) {
      yield { type: 'block-end', index: index++, block }
    }
    yield { type: 'finish', reason: { kind: blocks.some(b => b.type === 'tool-call') ? 'tool-calls' : 'stop' } }
  }

const applyCall = (id, folds) => ({
  type: 'tool-call',
  id,
  name: 'fhcxt',
  arguments: JSON.stringify({ action: 'apply', folds })
})

const harness = ({ script, config = {}, auxiliaryModel, usePrepareCall = false, onStream }) => {
  const dir = mkdtempSync(join(tmpdir(), 'fhcxt-cmd-'))
  const options = resolveOptions(
    {
      maxItemChars: 50, // mirror cap must NOT clip the full context shown to the free model
      curateDelegationProvider: 'magpie',
      curateDelegationModel: 'group/free',
      curateDelegationTimeoutMs: 5000,
      commandTargetTokens: 3000,
      ...config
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
  const requests = []
  let step = 0
  const stream = request => {
    requests.push(request)
    onStream?.(request, step)
    const blocks = script[Math.min(step++, script.length - 1)]
    return streamOfBlocks(blocks)(request)
  }
  const llm = usePrepareCall
    ? {
        prepareCall: async callConfig => ({
          config: { ...callConfig, reasoningEffort: 'low' },
          stream: request => stream(request)
        })
      }
    : { stream }
  const auxiliaryService =
    auxiliaryModel === undefined
      ? {
          config: {
            model: { get: () => ({ provider: 'magpie', model: 'group/aux-default' }) },
            candidates: []
          }
        }
      : auxiliaryModel
  const { curateFull } = createDelegate({
    options,
    debug: () => {},
    llmOf: () => llm,
    auxiliaryOf: () => auxiliaryService,
    adopt
  })
  return { options, session, state, curateFull, requests }
}

test('curateFull runs survey, drives fhcxt apply tool calls and leaves no survey line or gate behind', async () => {
  const h = harness({
    script: [
      // Round 1: free model wrongly answers prose/JSON text instead of calling the tool.
      [{ type: 'text', text: '{"folds":[]}' }],
      // Round 2: model calls fhcxt apply with the block #2 span (the survey hint names #2-#3).
      [applyCall('call-1', [[2, 2, 'tool searched and found x']])]
    ]
  })
  const result = await h.curateFull(h.session, h.state)
  assert.equal(result.rejected, undefined)
  assert.match(result.text, /context edit applied: 1 change/)

  assert.equal(h.requests.length, 2)
  const first = h.requests[0]
  assert.equal(first.provider, 'magpie')
  assert.equal(first.model, 'group/aux-default')
  assert.equal(first.tools.length, 1)
  assert.equal(first.tools[0].name, 'fhcxt')
  assert.match(first.system, /action "apply"/)
  const prompt = first.messages[0].content[0].text
  assert.ok(prompt.includes('SURVEY:') && prompt.includes('hint:folds='), 'auto-survey output reaches the model')
  assert.ok(prompt.includes('#2') && prompt.includes('FULL CONTEXT BY BLOCK:'))
  assert.ok(prompt.includes(bigToolOutput), 'full 20k tool output reaches the auxiliary model')
  assert.ok(prompt.includes(callArgMarker), 'full tool-call arguments reach the auxiliary model')
  assert.ok(!prompt.includes('[truncated in this file only'))

  // Round 2 carries the assistant tool-free text and the user nudge back into messages.
  const secondMessages = h.requests[1].messages
  assert.equal(secondMessages.at(-2).role, 'assistant')
  assert.match(secondMessages.at(-1).content[0].text, /Nothing was compressed/)

  const after = buildItems(h.session, 0)
  assert.ok(!after.some(item => item.text === bigToolOutput), 'folded tool output left the surface')
  assert.ok(after.some(item => item.text.includes('tool searched and found x')))
  assert.ok(
    after.some(item => item.text === 'keep this request'),
    'user message stays verbatim'
  )

  // No leftover fresh status line or armed survey gate on the main model's next turn.
  assert.equal(h.state.table.owed(), false)
  assert.equal(h.state.status.fresh, false)
  assert.equal(surveyText({ state: h.state, options: h.options }), null)
})

test('a refused apply is fed back as a tool result with toolCallId and the model retries', async () => {
  const h = harness({
    script: [
      // Crossing block #1 (real user message) is refused by apply's intake.
      [applyCall('call-bad', [[1, 2, 'crosses user']])],
      [applyCall('call-good', [[2, 3, 'folded both steps']])]
    ]
  })
  const result = await h.curateFull(h.session, h.state)
  assert.equal(result.rejected, undefined)
  const second = h.requests[1].messages
  const toolMsg = second.at(-1)
  assert.equal(toolMsg.role, 'tool')
  assert.equal(toolMsg.toolCallId, 'call-bad')
  assert.equal(toolMsg.isError, true)
  assert.match(toolMsg.content[0].text, /context edit not applied/)
  assert.ok(buildItems(h.session, 0).some(item => item.text.includes('folded both steps')))
})

test('curateFull refuses cleanly when survey has no foldable span, without calling the model', async () => {
  const h = harness({
    script: [[]],
    config: { curateDelegationProvider: 'magpie' }
  })
  // Replace surface with user-only messages: every block is protected.
  h.session.surface.nodes.splice(0, h.session.surface.nodes.length, '1')
  const result = await h.curateFull(h.session, h.state)
  assert.ok(typeof result.rejected === 'string')
  assert.equal(h.requests.length, 0)
})

test('command handler rejects non-idle agent and concurrent runs', async () => {
  const h = harness({ script: [[applyCall('c1', [[2, 2, 'ok']])]] })
  const definition = createCurateCommand({
    options: h.options,
    stateFor: () => h.state,
    curateFull: h.curateFull
  })
  const busy = await definition.handler({ rawInput: '', agent: { session: h.session, status: 'running' } })
  assert.equal(busy.kind, 'error')
  assert.match(busy.text, /running a turn/)
  assert.equal(h.requests.length, 0)

  const badArgs = await definition.handler({ rawInput: 'extra', agent: { session: h.session, status: 'idle' } })
  assert.equal(badArgs.kind, 'error')

  let release
  const gate = new Promise(resolve => {
    release = resolve
  })
  const slow = createCurateCommand({
    options: h.options,
    stateFor: () => h.state,
    curateFull: async () => {
      await gate
      return { rejected: 'stopped' }
    }
  })
  const agent = { session: {}, status: 'idle' }
  const first = slow.handler({ rawInput: '', agent })
  const second = await slow.handler({ rawInput: '', agent })
  assert.equal(second.kind, 'error')
  assert.match(second.text, /already running/)
  release()
  await first
})

test('resolveOptions validates curateCommand and commandTargetTokens', () => {
  const warnings = []
  const options = resolveOptions({ curateCommand: 'Bad Name', commandTargetTokens: -1 }, m => warnings.push(m))
  assert.equal(options.curateCommand, 'fhcxt-aux')
  assert.equal(options.commandTargetTokens, 4000)
  assert.equal(warnings.length, 2)
  assert.equal(resolveOptions({ curateCommand: '' }, () => {}).curateCommand, '')
})

test('an explicit provider/model argument overrides the default auxiliary model and splits on the first slash', async () => {
  const h = harness({
    script: [[applyCall('c1', [[2, 2, 'explicit ok']])]],
    usePrepareCall: true
  })
  const result = await h.curateFull(h.session, h.state, undefined, 'magpie/group/custom-model')
  assert.equal(result.rejected, undefined)
  assert.equal(h.requests[0].provider, 'magpie')
  assert.equal(h.requests[0].model, 'group/custom-model')
  assert.equal(h.requests[0].reasoningEffort, 'low', 'prepared call.config fields reach the stream')
})

test('an automatic shared auxiliary model picks its first candidate and falls back to curateDelegation without service', async () => {
  const autoH = harness({
    script: [[applyCall('c1', [[2, 2, 'auto ok']])]],
    auxiliaryModel: {
      config: {
        model: { get: () => 'automatic' },
        candidates: [{ provider: 'p1', model: 'm1' }]
      }
    }
  })
  const r1 = await autoH.curateFull(autoH.session, autoH.state)
  assert.equal(r1.rejected, undefined)
  assert.equal(autoH.requests[0].provider, 'p1')
  assert.equal(autoH.requests[0].model, 'm1')

  const fallbackH = harness({
    script: [[applyCall('c1', [[2, 2, 'fallback ok']])]],
    auxiliaryModel: null
  })
  const r2 = await fallbackH.curateFull(fallbackH.session, fallbackH.state)
  assert.equal(r2.rejected, undefined)
  assert.equal(fallbackH.requests[0].provider, 'magpie')
  assert.equal(fallbackH.requests[0].model, 'group/free')
})

test('a loop that never commits releases the survey gate and fresh status before returning the refusal', async () => {
  const h = harness({
    script: [
      // Always crosses user block #1; every round fails apply.
      [applyCall('c-bad', [[1, 2, 'crosses user']])]
    ]
  })
  const result = await h.curateFull(h.session, h.state)
  assert.ok(typeof result.rejected === 'string')
  assert.equal(h.requests.length, 6)
  assert.equal(h.state.table.owed(), false)
  assert.equal(h.state.status.fresh, false)
  assert.equal(h.state.table.toolRefusal('bash'), null)
  assert.equal(surveyText({ state: h.state, options: h.options }), null)
})

test('curateFull never arms the shared survey gate and uses its own purpose so magpie headers stay off', async () => {
  const seen = { purposes: [], owed: [] }
  let stateRef
  const h = harness({
    script: [[applyCall('c1', [[2, 2, 'purpose ok']])]],
    onStream: request => {
      seen.purposes.push(request.purpose)
      seen.owed.push(stateRef.table.owed())
    }
  })
  stateRef = h.state
  const result = await h.curateFull(h.session, h.state)
  assert.equal(result.rejected, undefined)
  assert.deepEqual(seen.purposes, ['freehand-fhcxt-aux'])
  assert.ok(
    seen.owed.every(v => v === false),
    'auxiliary table never arms the main session gate'
  )
})

test('a partial apply reports skipped folds in the result text shown to the user', async () => {
  const h = harness({
    script: [
      [
        applyCall('c-partial', [
          [1, 2, 'crosses user'],
          [2, 2, 'fold legal block']
        ])
      ]
    ]
  })
  const result = await h.curateFull(h.session, h.state)
  assert.equal(result.rejected, undefined)
  assert.match(result.text, /skipped:/)
  assert.match(result.text, /fold legal block|1 change/)
})

test('if the main agent wakes mid-loop, apply is aborted before touching the surface and prior status restored', async () => {
  const agent = { status: 'idle' }
  const h = harness({
    script: [[applyCall('c-wake', [[2, 2, 'should not run']])]],
    onStream: () => {
      agent.status = 'running'
    }
  })
  h.state.status.set('keep my status', true)
  const beforeNodes = [...h.session.surface.nodes]
  const result = await h.curateFull(h.session, h.state, undefined, '', agent)
  assert.ok(typeof result.rejected === 'string')
  assert.match(result.rejected, /agent started a turn/)
  assert.deepEqual(h.session.surface.nodes, beforeNodes, 'surface unchanged after waking agent')
  assert.equal(h.state.status.text, 'keep my status')
  assert.equal(h.state.status.fresh, true)
})

test('result text has a short first line plus newline-separated details so the command card expands', async () => {
  const h = harness({
    script: [[applyCall('c-ml', [[2, 2, 'expandable fold']])]]
  })
  const definition = createCurateCommand({
    options: h.options,
    stateFor: () => h.state,
    curateFull: h.curateFull
  })
  const ok = await definition.handler({ rawInput: '', agent: { session: h.session, status: 'idle' } })
  assert.equal(ok.kind, 'success')
  assert.ok(ok.text.includes('\n'), 'newline enables GenericCommandCard body')
  assert.ok(ok.text.split('\n')[0].length < 80)
  assert.match(ok.text.split('\n').slice(1).join('\n'), /context edit applied: 1 change/)

  const failing = createCurateCommand({
    options: h.options,
    stateFor: () => h.state,
    curateFull: async () => ({ rejected: 'first reason\nsecond detail' })
  })
  const err = await failing.handler({ rawInput: '', agent: { session: h.session, status: 'idle' } })
  assert.equal(err.kind, 'error')
  assert.equal(err.text.split('\n')[0], 'fhcxt compression not applied')
  assert.match(err.text, /second detail/)
})

test('commitPlan emits an adjacent compaction/prune shadow price before every replacement', async () => {
  const tokenMeter = { estimateMessage: () => 1234 }
  // Range replacement from a real fold.
  const folded = harness({ script: [[applyCall('c-sp', [[2, 2, 'shadow priced']])]] })
  folded.state.tokenMeter = tokenMeter
  const r = await folded.curateFull(folded.session, folded.state)
  assert.equal(r.rejected, undefined)
  const log = await folded.session.readEvents(0, folded.session.seq)
  const replaces = log.filter(e => e.surfaceOp?.op === 'replace')
  assert.ok(replaces.length >= 1)
  for (const replace of replaces) {
    const prev = log.find(e => e.seq === replace.seq - 1)
    assert.equal(prev?.type, 'compaction/prune')
    assert.equal(prev.data.shadowedRange.start, replace.surfaceOp.startSeq)
    assert.equal(prev.data.shadowedRange.end, replace.surfaceOp.endSeq)
    assert.equal(prev.data.shadowedTokenCount, prev.data.shadowedSeqs.length * 1234)
  }

  // Single-node tool-result edit is also metered (unclaimed single non-system replace folds at 0).
  const session = mutableSession(items)
  const beforeSeq = session.seq
  commitPlan(session, { edits: [{ pos: 0, seq: 3, text: 'trimmed' }], ranges: [], adds: [] }, tokenMeter)
  const log2 = await session.readEvents(0, session.seq)
  assert.equal(session.seq, beforeSeq + 2)
  const prune = log2.find(e => e.type === 'compaction/prune')
  const replacement = log2.find(e => e.surfaceOp?.op === 'replace')
  assert.equal(replacement.seq, prune.seq + 1)
  assert.deepEqual(prune.data.shadowedRange, { start: 3, end: 3 })
  assert.deepEqual(prune.data.shadowedSeqs, [3])
})

test('a refused replacement never leaves an orphan compaction/prune in the log', async () => {
  const tokenMeter = { estimateMessage: () => 1234 }
  const session = mutableSession(items)
  session.failNextReplace = true
  assert.throws(() =>
    commitPlan(
      session,
      { edits: [], ranges: [{ pos: 1, startSeq: 2, endSeq: 3, seqs: [2, 3], text: 'folded' }], adds: [] },
      tokenMeter
    )
  )
  assert.equal(session.seq, 100)
  assert.deepEqual(session.surface.nodes, ['1', '2', '3', '4'])

  // A range not on the current surface has no exact span, so no prune is emitted.
  session.failNextReplace = false
  assert.throws(() =>
    commitPlan(
      session,
      { edits: [], ranges: [{ pos: 1, startSeq: 98, endSeq: 99, seqs: [98, 99], text: 'stale' }], adds: [] },
      tokenMeter
    )
  )
  assert.equal(session.seq, 100)
  const log = await session.readEvents(0, session.seq)
  assert.ok(!log.some(event => event.type === 'compaction/prune'))
})
