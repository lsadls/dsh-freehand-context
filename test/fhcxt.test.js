/**
 * Regression tests for the `fhcxt` tool's pure layer and its `apply` entry point.
 *
 * The fold contract has three parts that used to be separate programs — the block table, the plan
 * validator, and the summary check — so the tests are grouped by which guarantee they pin:
 * block numbering (a fold endpoint must stay legal after an edit), the plan (a fold must not empty a
 * user message or separate a tool call from its result), and the tool itself (bad arguments must come
 * back as text, never as a throw).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  apply,
  blockRanges,
  foldsToItems,
  planEdits,
  approxTokens,
  itemTokens,
  surfaceTokens,
  isSurveyItem,
  tailHint,
  renderSurvey,
  resolveContextPath,
  createFhcxtTool,
  surveyText,
  parseCurationPlan,
  curationPrompt,
  contextBreakdown,
  instructionAuthority,
  withPrices
} from '../index.js'
import { blocks, foldRangeProblem } from '../lib/blocks.js'
import { buildItems } from '../lib/surface.js'
import { createState } from '../lib/state.js'
import { createCuration } from '../lib/curation.js'
import { estimate, record, scanUsage } from '../lib/sizing.js'
import { createMirror } from '../lib/mirror.js'
import { createSurveyTable } from '../lib/table.js'
import { createStepHook } from '../lib/step.js'
import { DEFAULTS, resolveOptions } from '../lib/options.js'

const call = (id, name = 'rg') => ({ id, name, arguments: '{}' })

/**
 * A session state for the pure-layer tests. `createState` is the module's own factory, so a test that
 * sets a facet is testing the shape production uses rather than a hand-rolled stub.
 */
const freshState = ({
  tokens = null,
  view = null,
  nodes = null,
  breakdown = null,
  status = null,
  fresh = false
} = {}) => {
  const state = createState({
    path: '.fhcxt/s/context.json',
    workspace: '.',
    tokenMeter: null,
    sessionProjections: null,
    seq: 0
  })
  state.survey.tokens = tokens
  state.survey.nodes = nodes
  state.survey.breakdown = breakdown
  state.surface.view = view
  state.status.text = status
  state.status.fresh = fresh
  return state
}

const messageOf = item => {
  const content = []
  for (const toolCall of item.toolCalls ?? []) {
    content.push({ type: 'tool-call', id: toolCall.id, name: toolCall.name, arguments: toolCall.arguments })
  }
  if (typeof item.text === 'string' && item.text.length > 0) content.push({ type: 'text', text: item.text })
  const message = { role: item.role, content }
  if (item.role === 'tool') message.source = { callId: item.callId }
  if (item.sourceKind !== undefined) message.source = { ...(message.source ?? {}), kind: item.sourceKind }
  if (item.baseline !== undefined) message.source = { ...(message.source ?? {}), baseline: item.baseline }
  if (item.skillName !== undefined) message.source = { ...(message.source ?? {}), name: item.skillName }
  return message
}

const eventOf = item => ({
  seq: item.seq,
  type: item.role === 'tool' ? 'tool/result' : 'user/message',
  data: { message: messageOf(item) }
})

/** A session stub exposing what `buildItems` and the log-backed `recall` read. */
const sessionOf = (items, extraEvents = []) => {
  const events = [...items.map(eventOf), ...extraEvents].sort((left, right) => left.seq - right.seq)
  const bySeq = new Map(events.map(event => [event.seq, event]))
  return {
    seq: events.length === 0 ? 0 : events[events.length - 1].seq + 1,
    surface: { nodes: items.map(item => String(item.seq)) },
    eventAt: seq => bySeq.get(Number(seq)),
    readEvents: async (fromSeq, toSeqExclusive) => events.slice(fromSeq, toSeqExclusive),
    deriveEventMessage(event) {
      return event.data.message
    }
  }
}

/** A session stub that also records appends, so the commit path can be exercised end to end. */
const mutableSession = items => {
  const events = items.map(eventOf)
  const bySeq = new Map(events.map(event => [event.seq, event]))
  const nodes = items.map(item => String(item.seq))
  let next = events[events.length - 1].seq + 1
  return {
    get seq() {
      return next
    },
    surface: { nodes },
    eventAt: seq => bySeq.get(Number(seq)),
    readEvents: async (fromSeq, toSeqExclusive) => events.slice(fromSeq, toSeqExclusive),
    // A `user/message` append carries the message itself; a `tool/result` append carries it under
    // `message`. The real session derives both, so the stub has to as well.
    deriveEventMessage: event => event.data?.message ?? (event.data?.role ? event.data : undefined),
    append(type, data, options = {}) {
      const event = { seq: next, type, data, ...options }
      events.push(event)
      bySeq.set(next, event)
      if (options?.surfaceOp === 'append') {
        nodes.push(String(next))
      } else if (options?.surfaceOp?.op === 'replace') {
        const from = nodes.findIndex(node => Number(node) === Number(options.surfaceOp.startSeq))
        const to = nodes.findIndex(node => Number(node) === Number(options.surfaceOp.endSeq))
        if (from >= 0 && to >= from) nodes.splice(from, to - from + 1, String(next))
      }
      next += 1
      return event
    }
  }
}

const surface = [
  { seq: 1, role: 'user', text: 'go' },
  { seq: 2, role: 'assistant', text: '', toolCalls: [call('c1')] },
  { seq: 3, role: 'tool', callId: 'c1', text: 'x'.repeat(2000) },
  { seq: 4, role: 'user', text: 'later' },
  { seq: 5, role: 'assistant', text: 'done' }
]
const known = new Set(surface.map(item => item.seq))

test('blockRanges groups a call with its results and breaks on an unanswered call', () => {
  const paired = blockRanges(surface)
  assert.equal(paired.length, 4)
  assert.deepEqual(paired[1], { start: 1, end: 2, survey: false })

  const broken = blockRanges([
    { seq: 1, role: 'assistant', text: '', toolCalls: [call('c1')] },
    { seq: 2, role: 'tool', callId: 'other', text: 'not mine' }
  ])
  assert.equal(broken.length, 2)
})

test('blockRanges flags a survey line but not ordinary user text', () => {
  assert.equal(isSurveyItem({ seq: 1, role: 'user', text: 'CURATE NOW over budget: x' }), true)
  assert.equal(isSurveyItem({ seq: 2, role: 'user', text: 'go' }), false)
  assert.equal(isSurveyItem({ seq: 3, role: 'assistant', text: 'CURATE NOW x' }), false)
  assert.deepEqual(blockRanges([{ seq: 1, role: 'user', text: 'CURATE status: ok' }]), [
    { start: 0, end: 0, survey: true }
  ])
})

test('the survey line head is a survey line, so it is never counted as evidence', () => {
  // The survey line is an instruction, not a bare tool name; a regex anchored on a colon missed every
  // survey line and let it into `curateHints` and `tailHint` as if the user had said it. `Use fhcxt`
  // stays recognised for old surfaces.
  assert.equal(
    isSurveyItem({ seq: 1, role: 'user', text: 'use fhcxt to compress now | over budget: 120,000; aim: 500' }),
    true
  )
  // The current head names the tool and the action; the older head stays recognised below.
  assert.equal(isSurveyItem({ seq: 8, role: 'user', text: 'Call fhcxt apply at next step | over budget' }), true)
  assert.equal(isSurveyItem({ seq: 9, role: 'user', text: 'Call fhcxt apply at next stepish' }), false)
  assert.equal(isSurveyItem({ seq: 2, role: 'user', text: 'use fhcxt to compress now' }), true)
  // Historical: the wrapper tag the plugin used to wrap its own message in. An older surface still
  // carries it, so a tagged line stays a survey line.
  assert.equal(
    isSurveyItem({
      seq: 5,
      role: 'user',
      text: '<fhcxt-reminder>\nuse fhcxt to compress now | over budget\n</fhcxt-reminder>'
    }),
    true
  )
  assert.equal(
    isSurveyItem({ seq: 6, role: 'user', text: '<fhcxt-reminder>\nfhcxt status: done\n</fhcxt-reminder>' }),
    true
  )
  assert.equal(isSurveyItem({ seq: 7, role: 'user', text: '<fhcxt-reminder>go</fhcxt-reminder>' }), false)
  assert.equal(isSurveyItem({ seq: 3, role: 'user', text: 'Use fhcxt | over budget: 120,000; aim: 500' }), true)
  assert.equal(isSurveyItem({ seq: 4, role: 'user', text: 'use fhcxt to compress nowish, not the tool' }), false)
})

test('foldsToItems emits {seq} for kept items and one replaces entry per run', () => {
  const items = foldsToItems(surface, [{ start: 1, end: 2, from: 2, to: 3, summary: 'note' }])
  assert.deepEqual(items, [{ seq: 1 }, { replaces: [2, 3], text: 'note' }, { seq: 4 }, { seq: 5 }])
})

test('a kept {seq} entry with no text survives — the shape foldsToItems emits', () => {
  // This is the regression that made every fold across a user turn impossible: the plan read the
  // missing text as an empty string and then refused the user message as emptied.
  const items = foldsToItems(surface, [{ start: 1, end: 2, from: 2, to: 3, summary: 'next: x\nnote' }])
  const plan = planEdits({
    view: surface,
    document: { items },
    knownSeqs: known
  })
  assert.equal(plan.reject, undefined)
  assert.equal(plan.ranges.length, 1)
  assert.deepEqual(plan.ranges[0].seqs, [2, 3])
})

test('rewriting or emptying a user message is refused', () => {
  const items = surface.map(item => ({ ...item }))
  items[0] = { seq: 1, text: '' }
  const plan = planEdits({
    view: surface,
    document: { items },
    knownSeqs: known
  })
  assert.match(plan.reject, /item 1 is a user message/)
  const changed = planEdits({
    view: surface,
    document: { items: [{ seq: 1, text: 'changed the order' }] },
    knownSeqs: known
  })
  assert.match(changed.reject, /kept verbatim and in order/)
})

test('a replaces span covering a user message is refused, and omitted user messages are kept', () => {
  const spanning = planEdits({
    view: surface,
    document: { items: [{ replaces: [1, 2], text: 'next: x' }] },
    knownSeqs: known
  })
  assert.match(spanning.reject, /covers user message item 1/)
  assert.match(spanning.reject, /Split the span around it/)

  const dropped = planEdits({
    view: surface,
    document: { items: [{ seq: 2 }, { seq: 3 }, { seq: 5 }] },
    knownSeqs: known
  })
  assert.equal(dropped.reject, undefined)
  assert.equal(
    dropped.ranges.some(range => range.seqs.includes(1) || range.seqs.includes(4)),
    false
  )
})

test('plugin summaries are editable history, while missing sourceKind means a real user message', () => {
  const summaryView = [
    { seq: 1, role: 'user', text: 'next: x', sourceKind: 'freehand-prune' },
    { seq: 2, role: 'user', text: 'real', sourceKind: 'user' }
  ]
  const summary = planEdits({
    view: summaryView,
    document: { items: [{ replaces: [1, 1], text: 'next: y' }, { seq: 2 }] },
    knownSeqs: new Set([1, 2])
  })
  assert.equal(summary.reject, undefined)
  const real = planEdits({
    view: summaryView,
    document: { items: [{ seq: 1 }, { replaces: [2, 2], text: 'next: y' }] },
    knownSeqs: new Set([1, 2])
  })
  assert.match(real.reject, /covers user message item 2/)

  const built = buildItems(
    sessionOf([
      { seq: 1, role: 'user', text: 'go', sourceKind: 'user' },
      { seq: 2, role: 'user', text: 'next: summary', sourceKind: 'freehand-prune' }
    ]),
    0
  )
  assert.equal(built[0].sourceKind, 'user')
  assert.equal(built[1].sourceKind, 'freehand-prune')
})

test('a delegated plan that folds a user block is refused and the prompt states the keep rule', () => {
  const crossing = parseCurationPlan(JSON.stringify({ folds: [{ from: 1, to: 2, summary: 'next: x' }] }), surface)
  assert.match(crossing.reject, /covers user message item 1/)
  assert.match(crossing.reject, /Split the fold around that block/)
  const valid = parseCurationPlan(JSON.stringify({ folds: [{ from: 2, to: 2, summary: 'next: x' }] }), surface)
  assert.equal(valid.reject, undefined)
  assert.equal(valid.folds.length, 1)
  const prompt = curationPrompt(surface, {})
  assert.match(prompt, /every user message stays verbatim and in order/)
  assert.match(prompt, /never include a user block in a fold range/)
})

test('the tool apply refuses a fold that covers a user block', async () => {
  const tool = createFhcxtTool({
    stateFor: () => ({ status: '', table: createSurveyTable() }),
    adopt: async () => ({ ok: true }),
    options: { maxItemChars: 0 }
  })
  const exec = { agent: { session: sessionOf(surface) } }
  const result = await tool.execute({ action: 'apply', folds: [[1, 2, 'next: x']] }, exec)
  assert.equal(result.ok, false)
  assert.match(result.rendered, /covers user message block #1/)
  assert.match(result.rendered, /verbatim and in order/)
})

test('an unknown or repeated seq is refused', () => {
  const unknown = planEdits({
    view: surface,
    document: { items: [{ seq: 99, text: 'x' }] },
    knownSeqs: known
  })
  assert.match(unknown.reject, /99 is not in your context/)

  const twice = planEdits({
    view: surface,
    document: {
      items: [
        { seq: 1, text: 'go' },
        { seq: 1, text: 'go' }
      ]
    },
    knownSeqs: known
  })
  assert.match(twice.reject, /item 1 appears twice/)
})

test('keeping an item added after the mirror was written is a no-op, not a refusal', () => {
  // `state.blocked = raw` stops the mirror being rewritten, so a refusal that tells the model to
  // re-read sends it back to the same file: the unseen id never appears there and every attempt is
  // refused the same way. Carrying it unchanged costs nothing, since `dropped` only filters known ids.
  const view = [...surface, { seq: 6, role: 'user', text: 'the new turn' }]
  const kept = planEdits({
    view: view,
    document: { items: [...surface.map(item => ({ seq: item.seq })), { seq: 6 }] },
    knownSeqs: known
  })
  assert.equal(kept.reject, undefined)
  assert.equal(
    kept.edits.some(edit => edit.seq === 6),
    false
  )
  const verbatim = planEdits({
    view: view,
    document: { items: [{ seq: 1 }, { seq: 6, text: 'the new turn' }] },
    knownSeqs: known
  })
  assert.equal(verbatim.reject, undefined)
})

test('rewriting or spanning an item added after the mirror was written is still refused', () => {
  const view = [...surface, { seq: 6, role: 'user', text: 'the new turn' }]
  const rewrite = planEdits({
    view: view,
    document: { items: [{ seq: 6, text: 'edited' }] },
    knownSeqs: known
  })
  assert.match(rewrite.reject, /Item 6 was added after the mirror you read was written/)
  assert.match(rewrite.reject, /fhcxt survey/)

  const span = planEdits({
    view: view,
    document: { items: [{ replaces: [5, 6], text: 'next: x' }] },
    knownSeqs: known
  })
  assert.match(span.reject, /"replaces" \[5, 6\]: item 6 was added after the mirror you read was written/)
  assert.match(span.reject, /fhcxt survey/)
})

test('a backwards replaces span is refused', () => {
  const plan = planEdits({
    view: surface,
    document: { items: [{ replaces: [3, 2], text: 'x' }] },
    knownSeqs: known
  })
  assert.match(plan.reject, /is backwards/)
})

test('a span that separates a tool call from its result is refused', () => {
  const plan = planEdits({
    view: surface,
    document: { items: [{ replaces: [2, 2], text: 'x' }, { seq: 1 }, { seq: 3 }, { seq: 4 }, { seq: 5 }] },
    knownSeqs: known
  })
  assert.match(plan.reject, /tool call "c1"/)
})

test('a dropped tool result is emptied, a dropped call-carrying reply is kept', () => {
  const plan = planEdits({
    view: surface,
    document: { items: [{ seq: 1 }, { seq: 4 }, { seq: 5 }] },
    knownSeqs: known
  })
  assert.equal(plan.reject, undefined)
  assert.ok(plan.edits.some(edit => edit.seq === 3 && edit.text === ''))
})

test('approxTokens keeps ASCII at ~4 chars per token and CJK at ~1', () => {
  assert.equal(approxTokens('abcd'.repeat(250)), 250)
  assert.equal(approxTokens('中'.repeat(100)), 100)
  assert.equal(approxTokens(''), 0)
})

test('the tool refuses bad folds as text instead of throwing', async () => {
  const items = surface
  const state = freshState()
  const adopt = async () => ({ ok: true })
  const tool = createFhcxtTool({ stateFor: () => state, adopt, options: { maxItemChars: 0 } })
  const exec = { agent: { session: sessionOf(items) } }

  const notInteger = await tool.execute({ action: 'apply', folds: [[1.5, 2, 'x']] }, exec)
  assert.equal(notInteger.ok, false)
  assert.match(notInteger.rendered, /need integer block numbers/)

  const outOfRange = await tool.execute({ action: 'apply', folds: [[1, 99, 'x']] }, exec)
  assert.match(outOfRange.rendered, /outside the block table/)

  const emptySummary = await tool.execute({ action: 'apply', folds: [[2, 2, '   ']] }, exec)
  assert.match(emptySummary.rendered, /empty summary/)

  const noFolds = await tool.execute({ action: 'apply' }, exec)
  assert.match(noFolds.rendered, /folds is empty/)

  const wrongShape = await tool.execute({ action: 'apply', folds: [{ from: 2, to: 2, summary: 'x' }] }, exec)
  assert.match(wrongShape.rendered, /every fold is \[fromBlock, toBlock, summary\]/)
})

test('quoted integer block numbers are normalized, and non-numeric strings still refuse', async () => {
  const state = freshState()
  let received
  const tool = createFhcxtTool({
    stateFor: () => state,
    adopt: async (_session, _state, _raw, _origin, folds) => {
      received = folds
      return { ok: true }
    },
    options: { maxItemChars: 0 }
  })
  const exec = { agent: { session: sessionOf(surface) } }

  const quoted = await tool.execute({ action: 'apply', folds: [['#2', '2', ' summary ']] }, exec)
  assert.equal(quoted.ok, true)
  assert.equal(received[0].fromBlock, 2)
  assert.equal(received[0].toBlock, 2)
  assert.equal(received[0].summary, 'summary')

  // A separate state: the successful apply above armed the stale-number guard, which would refuse
  // before the argument check and hide the very rejection under test.
  const badTool = createFhcxtTool({
    stateFor: () => freshState(),
    adopt: async () => ({ ok: true }),
    options: { maxItemChars: 0 }
  })
  const bad = await badTool.execute({ action: 'apply', folds: [['two', 3, 'x']] }, exec)
  assert.equal(bad.ok, false)
  assert.match(bad.rendered, /need integer block numbers/)
})

test('a JSON-encoded folds string is parsed, and a non-array folds is refused whole', async () => {
  // The model sent `folds` as one JSON string; iterating it char by char turned the refusal into
  // dozens of single-character fold errors instead of one actionable answer.
  const state = freshState()
  let received
  const tool = createFhcxtTool({
    stateFor: () => state,
    adopt: async (_session, _state, _raw, _origin, folds) => {
      received = folds
      return { ok: true }
    },
    options: { maxItemChars: 0 }
  })
  const exec = { agent: { session: sessionOf(surface) } }

  const encoded = await tool.execute({ action: 'apply', folds: '[[2,2,"kept note"]]' }, exec)
  assert.equal(encoded.ok, true)
  assert.equal(received[0].fromBlock, 2)

  const badTool = createFhcxtTool({
    stateFor: () => freshState(),
    adopt: async () => ({ ok: true }),
    options: { maxItemChars: 0 }
  })
  const notJson = await badTool.execute({ action: 'apply', folds: 'not json' }, exec)
  assert.equal(notJson.ok, false)
  assert.match(notJson.rendered, /folds must be an array of \[fromBlock, toBlock, summary\]/)
  assert.match(notJson.rendered, /4 blocks/)
  assert.doesNotMatch(notJson.rendered, /skipped:/)

  const object = await badTool.execute({ action: 'apply', folds: { from: 2, to: 2 } }, exec)
  assert.equal(object.ok, false)
  assert.match(object.rendered, /folds must be an array/)
  assert.doesNotMatch(object.rendered, /skipped:/)
})

test('a survey block may be named in a fold, and refusals name the table size', async () => {
  // A survey line is re-injected every step and `planEdits` retires it on its own, so naming one
  // is legal though unnecessary. A refusal still carries the table's size: the retry cannot spend a survey
  // round trip on learning it, because that survey is itself two new blocks.
  const withSurvey = [
    { seq: 1, role: 'user', text: 'go' },
    { seq: 2, role: 'user', text: 'CURATE NOW over budget: x' },
    { seq: 3, role: 'assistant', text: 'done' }
  ]
  const state = freshState()
  const tool = createFhcxtTool({
    stateFor: () => state,
    adopt: async () => ({ ok: true }),
    options: { maxItemChars: 0 }
  })
  const exec = { agent: { session: sessionOf(withSurvey) } }

  const onSurvey = await tool.execute({ action: 'apply', folds: [[2, 2, 'next: x']] }, exec)
  assert.equal(onSurvey.ok, true)

  await tool.execute({ action: 'survey' }, exec)
  const outside = await tool.execute({ action: 'apply', folds: [[1, 99, 'next: x']] }, exec)
  assert.equal(outside.ok, false)
  assert.match(outside.rendered, /3 blocks, 1 of them survey lines/)
})

test('a survey line inside a fold range is legal', async () => {
  // A survey line is re-injected every step, so a span that covers one is swallowed for free.
  const withSurvey = [
    { seq: 1, role: 'user', text: 'go' },
    { seq: 2, role: 'assistant', text: 'a', toolCalls: [call('c1')] },
    { seq: 3, role: 'tool', callId: 'c1', text: 'out' },
    { seq: 4, role: 'user', text: 'CURATE NOW over budget: x' },
    { seq: 5, role: 'assistant', text: 'done' }
  ]
  const state = freshState({ view: withSurvey })
  const tool = createFhcxtTool({
    stateFor: () => state,
    adopt: async () => ({ ok: true }),
    options: { maxItemChars: 0 }
  })
  const exec = { agent: { session: sessionOf(withSurvey) } }
  const spanning = await tool.execute({ action: 'apply', folds: [[2, 4, 'next: x']] }, exec)
  assert.equal(spanning.ok, true)
  assert.notEqual(state.table.staleRefusal(), null)
})

test('every bad fold is named in one refusal, with the table size', async () => {
  // A retry that fixes only the first problem spends another round trip, and each round trip adds two
  // blocks to the table it is trying to shrink.
  const view = [
    { seq: 1, role: 'user', text: 'go' },
    { seq: 2, role: 'assistant', text: 'a', toolCalls: [call('c1')] },
    { seq: 3, role: 'tool', callId: 'c1', text: 'out' },
    { seq: 4, role: 'assistant', text: 'done' }
  ]
  const state = freshState({ view })
  const tool = createFhcxtTool({
    stateFor: () => state,
    adopt: async () => ({ ok: true }),
    options: { maxItemChars: 0 }
  })
  const exec = { agent: { session: sessionOf(view) } }
  const refused = await tool.execute(
    {
      action: 'apply',
      folds: [
        [1, 2, 'x'],
        [2, 2, '  '],
        [2, 99, 'x']
      ]
    },
    exec
  )
  assert.equal(refused.ok, false)
  assert.match(refused.rendered, /covers user message block #1/)
  assert.match(refused.rendered, /empty summary/)
  assert.match(refused.rendered, /outside the block table/)
  assert.match(refused.rendered, /3 blocks, 0 of them survey lines/)
})

test('a bad fold beside a legal one is skipped and named, and the legal one commits', async () => {
  const view = [
    { seq: 1, role: 'user', text: 'go' },
    { seq: 2, role: 'assistant', text: 'a', toolCalls: [call('c1')] },
    { seq: 3, role: 'tool', callId: 'c1', text: 'out' },
    { seq: 4, role: 'assistant', text: 'done' }
  ]
  const state = freshState({ view })
  let committed = null
  const tool = createFhcxtTool({
    stateFor: () => state,
    adopt: async (_session, _state, _raw, _origin, folds) => {
      committed = folds
      return { ok: true }
    },
    options: { maxItemChars: 0 }
  })
  const exec = { agent: { session: sessionOf(view) } }
  const result = await tool.execute(
    {
      action: 'apply',
      folds: [
        [2, 3, 'conclusion'],
        [1, 2, 'covers user'],
        [2, 99, 'out of bounds']
      ]
    },
    exec
  )
  assert.equal(result.ok, true)
  assert.deepEqual(
    committed.map(fold => [fold.fromBlock, fold.toBlock]),
    [[2, 3]]
  )
  assert.match(result.rendered, /skipped: fold #1-#2 \(covers user message block #1/)
  assert.match(result.rendered, /fold #2-#99 \(outside the block table/)
})

test('a call still executing does not block a plan that keeps it', () => {
  // The fold that answers `CURATE NOW` runs inside a tool call, so the newest assistant item has no
  // result yet. Demanding that pair refused every such fold; a span that covers the call is still
  // refused, because the result would then be appended to a surface without it.
  const executing = [
    { seq: 1, role: 'user', text: 'go' },
    { seq: 2, role: 'assistant', text: 'thinking' },
    { seq: 3, role: 'assistant', text: '', toolCalls: [call('now')] }
  ]
  const knownExecuting = new Set([1, 2, 3])

  const kept = planEdits({
    view: executing,
    document: { items: [{ seq: 1 }, { replaces: [2, 2], text: 'next: x' }, { seq: 3 }] },
    knownSeqs: knownExecuting
  })
  assert.equal(kept.reject, undefined)
  assert.equal(kept.ranges.length, 1)

  const covering = planEdits({
    view: executing,
    document: { items: [{ seq: 1 }, { replaces: [2, 3], text: 'next: x' }] },
    knownSeqs: knownExecuting
  })
  assert.match(covering.reject, /tool call "now"/)
})

test('overlapping folds keep the first span and skip the later one by name', async () => {
  // `foldsToItems` keys runs by their first surface index, so the second of two overlapping runs would
  // be dropped silently; it is skipped and named on the trailing line instead.
  const state = freshState()
  let committed = null
  const tool = createFhcxtTool({
    stateFor: () => state,
    adopt: async (_session, _state, _raw, _origin, folds) => {
      committed = folds
      return { ok: true }
    },
    options: { maxItemChars: 0 }
  })
  const overlapSurface = surface.map(item =>
    item.role === 'user' ? { ...item, text: `next: ${item.text}`, sourceKind: 'freehand-prune' } : item
  )
  const exec = { agent: { session: sessionOf(overlapSurface) } }

  const overlap = await tool.execute(
    {
      action: 'apply',
      folds: [
        [1, 3, 'next: a'],
        [2, 4, 'next: b']
      ]
    },
    exec
  )
  assert.equal(overlap.ok, true)
  assert.deepEqual(
    committed.map(fold => [fold.fromBlock, fold.toBlock]),
    [[1, 3]]
  )
  assert.match(overlap.rendered, /skipped: fold #2-#4 \(overlaps fold #1-#3/)
})

test('an executing call is allowed even when a survey line follows it', () => {
  // The newest assistant item is not always the last item: a survey line can be appended after the call
  // the current turn is running. Keying the exemption on the literal last item refused those folds.
  const view = [
    { seq: 1, role: 'assistant', text: 'a', toolCalls: [call('old')] },
    { seq: 2, role: 'tool', callId: 'old', text: 'r' },
    { seq: 3, role: 'assistant', text: '', toolCalls: [call('now')] },
    { seq: 4, role: 'user', text: 'CURATE status: idle' }
  ]
  const plan = planEdits({
    view: view,
    document: { items: [{ replaces: [1, 2], text: 'next: x' }, { seq: 3 }, { seq: 4 }] },
    knownSeqs: new Set([1, 2, 3, 4])
  })
  assert.equal(plan.reject, undefined)
  // The survey line after the call is retired on a range of its own, so the fold the model asked
  // for is the only `freehand-prune` one.
  assert.deepEqual(
    plan.ranges.map(range => [range.startSeq, range.endSeq, range.auto]),
    [
      [1, 2, undefined],
      [4, 4, 'survey']
    ]
  )
})

test('tailHint names the foldable span without a cache figure', () => {
  // The hint is the span only: a token figure beside it was one more number to reconcile with the
  // survey, and the model acts on the span.
  const withSurvey = [
    { seq: 1, role: 'assistant', text: 'a'.repeat(400), toolCalls: [call('c1')] },
    { seq: 2, role: 'tool', callId: 'c1', text: 'b'.repeat(400) },
    { seq: 3, role: 'user', text: `CURATE NOW x ${'c'.repeat(400)}` }
  ]
  // A survey block is never an endpoint: the plugin retires it on its own, so naming it in the hint
  // would spend a fold entry on a line that is already gone. It stays inside the run instead.
  assert.equal(tailHint(withSurvey), 'hint:folds=[[1,1,""]]')
})

test('tailHint names no survey block even when the survey ends the table', () => {
  // The survey the model is answering sits after the user message that split the table: without the
  // trim the hint would be `[[2,3]]`, a fold whose only gain is the survey line the plugin drops.
  const view = [
    { seq: 1, role: 'user', text: 'do the thing' },
    { seq: 2, role: 'assistant', text: 'a'.repeat(400), toolCalls: [call('c1')] },
    { seq: 3, role: 'tool', callId: 'c1', text: 'b'.repeat(400) },
    { seq: 4, role: 'user', text: '<fhcxt-reminder>\nuse fhcxt to compress now | over budget\n</fhcxt-reminder>' }
  ]
  assert.equal(tailHint(view), 'hint:folds=[[2,2,""]]')
  // A run that holds nothing but survey lines has no fold to name at all.
  assert.equal(tailHint([{ seq: 1, role: 'user', text: 'fhcxt status: context edit applied: 1 change' }]), '')
})

test('planEdits retires a survey line the model never mentioned', () => {
  // A survey line is the plugin's own and is re-injected every step, so the plugin drops it instead
  // of asking the model to fold it: the retirement is automatic, the note says what it retired, and a
  // model that keeps or rewrites the line cannot keep it alive.
  const view = [
    { seq: 1, role: 'assistant', text: 'a'.repeat(400), toolCalls: [call('c1')] },
    { seq: 2, role: 'tool', callId: 'c1', text: 'b'.repeat(400) },
    { seq: 3, role: 'user', text: '<fhcxt-reminder>\nuse fhcxt to compress now | over budget\n</fhcxt-reminder>' }
  ]
  const knownSeqs = new Set([1, 2, 3])
  const untouched = planEdits({ view, document: { items: [{ seq: 1 }, { seq: 2 }] }, knownSeqs })
  assert.equal(untouched.reject, undefined)
  assert.equal(untouched.ranges.length, 1)
  assert.deepEqual(untouched.ranges[0].seqs, [3])
  assert.equal(untouched.ranges[0].auto, 'survey')
  assert.equal(untouched.ranges[0].text, '')
  const rewritten = planEdits({
    view,
    document: { items: [{ seq: 1 }, { seq: 2 }, { seq: 3, text: 'keep this survey' }] },
    knownSeqs
  })
  assert.equal(rewritten.reject, undefined)
  assert.deepEqual(rewritten.ranges[0].seqs, [3])
  assert.equal(rewritten.ranges[0].text, '')
})

test('a retired survey line is committed as the plugin`s own collapse', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fhcxt-'))
  const session = mutableSession([
    { seq: 1, role: 'assistant', text: 'a'.repeat(400), toolCalls: [call('c1')] },
    { seq: 2, role: 'tool', callId: 'c1', text: 'b'.repeat(400) },
    { seq: 3, role: 'user', text: '<fhcxt-reminder>\nuse fhcxt to compress now | over budget\n</fhcxt-reminder>' }
  ])
  const state = createState({
    path: join(dir, 'context.json'),
    workspace: dir,
    tokenMeter: null,
    sessionProjections: null,
    seq: 0
  })
  const { write } = createMirror({ debug: () => {} })
  const { adopt } = createCuration({
    options: { maxItemChars: 0 },
    debug: () => {},
    write,
    estimate: () => ({ contextTokens: 100 })
  })
  const result = await adopt(session, state, JSON.stringify({ items: [{ seq: 1 }, { seq: 2 }] }), 'tool')
  assert.equal(result.ok, true)
  const written = JSON.parse(readFileSync(state.path, 'utf8'))
  const texts = written.items.map(item => item.text ?? '')
  assert.equal(
    texts.some(text => text.includes('Call fhcxt apply at next step')),
    false
  )
  assert.equal(
    texts.some(text => text.includes('survey retired')),
    false
  )
  assert.ok(texts.includes(''))
  const last = session.eventAt(session.seq - 1).data
  const source = last.source ?? last.message.source
  assert.equal(source.kind, 'freehand-collapse')
  assert.match(source.summary, /retired by the plugin/)
})

test('survey prints the fold spans last, so a fold needs no boundary derived from the table', () => {
  // The survey line names the trigger only, so the survey is where the spans and the size are read — and a
  // compression the user asked for arrives with no survey line at all.
  const view = [
    { seq: 1, role: 'assistant', text: 'a'.repeat(400), toolCalls: [call('c1')] },
    { seq: 2, role: 'tool', callId: 'c1', text: 'b'.repeat(400) },
    { seq: 3, role: 'user', text: 'next task' },
    { seq: 4, role: 'assistant', text: 'c'.repeat(400), toolCalls: [call('c2')] },
    { seq: 5, role: 'tool', callId: 'c2', text: 'd'.repeat(400) }
  ]
  const lines = renderSurvey({ session: sessionOf(view), state: freshState(), options: { maxItemChars: 0 } }).split(
    '\n'
  )
  assert.equal(lines[lines.length - 1], 'hint:folds=[[1,1,""],[3,3,""]]')
})

test('the survey hint is the folds argument apply takes', async () => {
  // The hint exists to save the round trip a boundary derived from the table costs: pasting it with the
  // placeholder summaries replaced must apply without editing a block number.
  const view = [
    { seq: 1, role: 'assistant', text: 'a'.repeat(400), toolCalls: [call('c1')] },
    { seq: 2, role: 'tool', callId: 'c1', text: 'b'.repeat(400) },
    { seq: 3, role: 'user', text: 'next task' },
    { seq: 4, role: 'assistant', text: 'c'.repeat(400), toolCalls: [call('c2')] },
    { seq: 5, role: 'tool', callId: 'c2', text: 'd'.repeat(400) }
  ]
  const state = freshState({ view })
  const session = sessionOf(view)
  const tool = createFhcxtTool({
    stateFor: () => state,
    adopt: async () => ({ ok: true }),
    options: { maxItemChars: 0 }
  })
  const exec = { agent: { session } }
  const surveyed = await tool.execute({ action: 'survey' }, exec)
  const hintLine = surveyed.rendered.split('\n').at(-1)
  const folds = JSON.parse(hintLine.slice('hint:folds='.length)).map(([from, to]) => [from, to, 'conclusion'])
  const applied = await tool.execute({ action: 'apply', folds }, exec)
  assert.equal(applied.ok, true)
})

test('survey carries the size and the aim, so the survey line names only the trigger', () => {
  // A curating step reads one table instead of reconciling a number on the survey line with a second
  // copy in the survey: `context=` is the size the trigger fired at and `aim=` the target it implies.
  const view = [
    { seq: 1, role: 'assistant', text: 'a'.repeat(400), toolCalls: [call('c1')] },
    { seq: 2, role: 'tool', callId: 'c1', text: 'b'.repeat(400) }
  ]
  const state = freshState({ tokens: 120000 })
  state.survey.verdict = { reasons: ['over budget'], atHit: true, aim: 500 }
  const text = renderSurvey({ session: sessionOf(view), state, options: { maxItemChars: 0 } })
  assert.match(text, /^context=120k aim=500$/m)
  // No verdict yet: the size still prints, the target does not.
  const quiet = freshState({ tokens: 120000 })
  assert.doesNotMatch(renderSurvey({ session: sessionOf(view), state: quiet, options: { maxItemChars: 0 } }), /aim=/)
})

test('survey prints no block count, total, survey count or role split: the block lines and the hint are the payload', () => {
  // Counts no fold decision reads were dropped: a fold is chosen from the block lines and the `hint:`
  // array, so `blocks=`, `tok=`, the survey count and the per-role totals rode on every survey for nothing.
  const text = renderSurvey({ session: sessionOf(surface), state: freshState(), options: { maxItemChars: 0 } })
  assert.doesNotMatch(text, /^blocks=/m)
  assert.doesNotMatch(text, /items=/)
  assert.doesNotMatch(text, /tok=/)
  assert.doesNotMatch(text, /surveys=/)
  assert.doesNotMatch(text, /^assistant=/m)
})

test('survey prints one size line: the provider request wins over the estimate, and aim rides on it', () => {
  // `state.survey.tokens` is the provider figure plus a chars/3.6 guess at the messages the step is
  // about to admit, so printing both read as `request=27k` beside a larger `context=28k`.
  const view = [{ seq: 1, role: 'assistant', text: 'a'.repeat(400) }]
  const state = freshState({ tokens: 28000 })
  state.surface.lastStepInput = 27000
  state.survey.verdict = { reasons: ['over budget'], atHit: true, aim: 500 }
  const text = renderSurvey({ session: sessionOf(view), state, options: { maxItemChars: 0 } })
  assert.match(text, /^request=27k aim=500$/m)
  assert.doesNotMatch(text, /^context=/m)
})

test('survey marks real user messages, plugin notes, survey and empty blocks in the table', () => {
  // A fold note is user-role but editable history: `isUserUtterance` excludes it, so the table
  // has to mark it apart from a real message or the model reads its own note as untouchable evidence.
  // One mark per block line replaces the `user:`/`summary:` listings, which re-printed seqs and sizes.
  const view = [
    { seq: 1, role: 'user', text: '<summary>task</summary>' },
    { seq: 2, role: 'user', text: '<summary>Next: x\nconclusion</summary>', sourceKind: 'freehand-prune' },
    { seq: 3, role: 'assistant', text: '' },
    { seq: 4, role: 'user', text: 'Use fhcxt | over budget: 1' }
  ]
  const text = renderSurvey({ session: sessionOf(view), state: freshState(), options: { maxItemChars: 0 } })
  assert.match(text, /^#1 1 user <summary>task<\/summary>$/m)
  assert.match(text, /^#2 2 summary Next: x conclusion$/m)
  assert.match(text, /^#3 3 empty$/m)
  assert.match(text, /^#4 4 survey Use fhcxt/m)
  assert.doesNotMatch(text, /not foldable/)
  assert.doesNotMatch(text, /, drop\)/)
})

test('the tool description carries argument rules and parameter schemas omit descriptions', async () => {
  const tool = createFhcxtTool({ stateFor: () => freshState(), adopt: async () => ({ ok: true }), options: {} })
  for (const parameter of Object.values(tool.parameters.properties)) {
    assert.equal('description' in parameter, false)
  }
  assert.match(tool.description, /one call for all/)
  assert.match(tool.description, /maxChars is the char cap, 0 = uncapped/)
  // The survey prints the folds array itself, so the description points at it instead of asking for a
  // boundary derived from the table: deriving one was the step the model re-checked before applying.
  assert.match(tool.description, /hint:folds=/)
  assert.match(tool.description, /every `""` is your summary/)
  // No deliberation pass before the call: the hint array is the argument, sent as it stands.
  assert.match(tool.description, /no draft, no second survey, send it in the same step/)
  assert.match(tool.description, /verbatim.*no draft/)
  assert.match(tool.description, /block numbers, not seqs, and quoted digits are read as integers/)
  assert.match(tool.description, /non-empty conclusions-only summary/)
  // The size line's two numbers are named nowhere else the model reads: the description says it.
  assert.match(tool.description, /`request=` last request size/)
  assert.match(tool.description, /`context=` estimate before any usage/)
  assert.match(tool.description, /`aim=` fold target size/)
  const state = freshState({ tokens: 120000, view: surface })
  const options = { curateAtContext: 1000, curateSinceEdit: 0, curateRepeatSteps: 0, curateAimRatio: 0.125 }
  const line = surveyText({ state, options })
  assert.doesNotMatch(line, /send every fold in one apply call/)
})

test('a stale refusal names how far each folded span moved the numbering', async () => {
  // The retry cannot spend a survey round trip on learning the new numbers, so the refusal carries the
  // shift: a span keeps its first number and everything below moves up by (to - from).
  const strip = [
    { seq: 1, role: 'user', text: 'go' },
    { seq: 2, role: 'assistant', text: 'a' },
    { seq: 3, role: 'assistant', text: 'b' },
    { seq: 4, role: 'assistant', text: 'c' },
    { seq: 5, role: 'user', text: 'later' }
  ]
  const state = freshState({ view: strip })
  const tool = createFhcxtTool({
    stateFor: () => state,
    adopt: async () => ({ ok: true }),
    options: { maxItemChars: 0 }
  })
  const exec = { agent: { session: sessionOf(strip) } }

  const first = await tool.execute({ action: 'apply', folds: [[2, 4, 'next: x']] }, exec)
  assert.equal(first.ok, true)
  assert.notEqual(state.table.staleRefusal(), null)

  const second = await tool.execute({ action: 'apply', folds: [[2, 4, 'next: y']] }, exec)
  assert.equal(second.ok, false)
  assert.match(second.rendered, /run fhcxt survey before retrying/)

  await tool.execute({ action: 'survey' }, exec)
  assert.equal(state.table.staleRefusal(), null)
})

test('a file edit clears the renumbering guard an apply left behind', async () => {
  // The guard blames "the previous apply", so a committed file edit — which renumbers the table just
  // the same — has to clear it, or the next apply is refused for a shift that no longer describes the
  // surface it is resolving against.
  const dir = mkdtempSync(join(tmpdir(), 'fhcxt-'))
  const session = mutableSession(surface)
  const state = createState({
    path: join(dir, 'context.json'),
    workspace: dir,
    tokenMeter: null,
    sessionProjections: null,
    seq: 0
  })
  const { write } = createMirror({ debug: () => {} })
  const { adopt } = createCuration({
    options: { maxItemChars: 0 },
    debug: () => {},
    write,
    estimate: () => ({ contextTokens: 100 })
  })
  state.table.foldCommitted()
  const view = buildItems(session, 0)
  state.surface.view = view
  const items = foldsToItems(view, [{ start: 1, end: 2, from: 2, to: 3, fromBlock: 2, toBlock: 3, summary: 'x' }])
  const result = await adopt(session, state, JSON.stringify({ items }), 'file')
  assert.equal(result.ok, true)
  assert.equal(state.table.staleRefusal(), null)
})

test('a second apply without a survey in between is refused instead of folding the renumbered table', async () => {
  // `foldsToItems` keys runs by surface index, so numbers from before a fold resolve against whatever
  // moved up — the reply still says `applied:` and the evidence the model meant to keep is gone.
  const state = freshState({ view: surface })
  const adopted = []
  const adopt = async () => {
    adopted.push(1)
    return { ok: true }
  }
  const tool = createFhcxtTool({ stateFor: () => state, adopt, options: { maxItemChars: 0 } })
  const exec = { agent: { session: sessionOf(surface) } }

  const first = await tool.execute({ action: 'apply', folds: [[2, 2, 'next: x']] }, exec)
  assert.equal(first.ok, true)

  const second = await tool.execute({ action: 'apply', folds: [[3, 3, 'next: y']] }, exec)
  assert.equal(second.ok, false)
  assert.equal(second.rendered, 'context edit not applied: run fhcxt survey before retrying')
  assert.doesNotMatch(second.rendered, /send every fold in one apply call/)
  assert.equal(adopted.length, 1, 'the refused call must not reach adopt')

  // Reading the table is what makes the numbers meaningful again.
  await tool.execute({ action: 'survey' }, exec)
  const third = await tool.execute({ action: 'apply', folds: [[2, 2, 'next: z']] }, exec)
  assert.equal(third.ok, true)
  assert.equal(adopted.length, 2)
})

test('an unknown action is refused instead of falling through to apply', async () => {
  // A misspelled action used to run the apply branch, so a typo folded the history it meant to inspect.
  const state = freshState()
  const adopted = []
  const adopt = async (_s, _st, body) => {
    adopted.push(body)
    return { ok: true }
  }
  const tool = createFhcxtTool({ stateFor: () => state, adopt, options: { maxItemChars: 0 } })
  const exec = { agent: { session: sessionOf(surface) } }

  const bogus = await tool.execute({ action: 'bogus', folds: [[1, 1, 'next: x']] }, exec)
  assert.equal(bogus.ok, false)
  assert.match(bogus.rendered, /unknown action "bogus"/)
  assert.equal(adopted.length, 0)
})

test('survey ignores folds and says so', async () => {
  const state = freshState()
  const tool = createFhcxtTool({
    stateFor: () => state,
    adopt: async () => ({ ok: true }),
    options: { maxItemChars: 0 }
  })
  const exec = { agent: { session: sessionOf(surface) } }
  const out = await tool.execute({ action: 'survey', folds: [[1, 1, 'next: x']] }, exec)
  assert.match(out.rendered, /survey is read-only/)
  const quiet = await tool.execute({ action: 'survey' }, exec)
  assert.doesNotMatch(quiet.rendered, /read-only/)
})

test('the survey line names the tool and the span it asks for', () => {
  const state = () =>
    freshState({
      tokens: 120000,
      view: [
        { seq: 1, role: 'user', text: 'hello' },
        { seq: 2, role: 'tool', callId: 'c1', text: 'x'.repeat(4000) }
      ]
    })
  const options = { curateAtContext: 1000, curateSinceEdit: 0, curateRepeatSteps: 0, curateAimRatio: 0.125 }
  const first = surveyText({ state: state(), options })
  // A user turn that names the tool: the arguments live in the tool's own schema, so the survey line does
  // not repeat them, and it carries no path the tool can find by itself.
  assert.equal(first, 'Call fhcxt apply at next step | over budget')
  // The line is the trigger alone: the table, the aim and the hint are the survey's own text.
  assert.doesNotMatch(first, /session_log|CURATE|file:|re-sent|aim:|hint:/)
  // No once-per-session explanation either: the tool's description carries the contract.
  const same = state()
  same.survey.tokens += 40000
  const again = surveyText({ state: same, options })
  assert.match(again, /^Call fhcxt apply at next step \|/)
})

test('a recorded measurement is a number, and the survey line fires from it', () => {
  // `record` stores the number, not the measurement object. Reading `.contextTokens` off it produced
  // `NaN`, which silenced every trigger and left the survey line out of every step after the split.
  const state = freshState({ view: [{ seq: 1, role: 'user', text: 'hello' }] })
  record(state, { contextTokens: 120000 })
  assert.equal(state.survey.tokens, 120000)
  const options = { curateAtContext: 1000, curateSinceEdit: 0, curateRepeatSteps: 0, curateAimRatio: 0.125 }
  assert.match(surveyText({ state, options }), /^Call fhcxt apply at next step \| over budget$/)
  // A heuristic measurement is not a reason to nag: it is marked and stays silent.
  record(state, { contextTokens: 120000, estimated: true })
  assert.equal(surveyText({ state, options }), null)
})

test('a refusal the model has already read is announced once, not every step', () => {
  // A model that keeps resending the same bad edit re-runs `adopt` every step; a status line that
  // never changes is read as housekeeping and costs a survey line per step, so the second identical
  // refusal stays silent. A different refusal, or any status after a real edit, shows again.
  const state = () => freshState({ tokens: 100, view: [{ seq: 1, role: 'user', text: 'hello' }] })
  const options = { curateAtContext: 100000, curateSinceEdit: 0, curateRepeatSteps: 0, curateAimRatio: 0.125 }
  const first = state()
  first.status.set('context edit not applied: Item 8 was added after the mirror you read was written; run fhcxt survey')
  assert.match(surveyText({ state: first, options }), /^fhcxt status: context edit not applied/)
  assert.equal(surveyText({ state: first, options }), null)
  first.status.set('context edit not applied: item 9 is not in your context')
  assert.match(surveyText({ state: first, options }), /item 9 is not in your context/)
  // A success is never suppressed: the same fold can land twice in one session.
  first.status.set('context edit applied: 1 change')
  assert.match(surveyText({ state: first, options }), /context edit applied/)
  assert.match(surveyText({ state: first, options }), /context edit applied/)
})

test('`recall` returns folded originals for a list of seq ranges', async () => {
  // The session log already keeps the events a fold replaced, so recall reads the log instead of a
  // side archive: one replace surface op is one fold, and its sourceEventSeqs name the originals.
  const originals = [
    { seq: 2, role: 'assistant', text: 'running', toolCalls: [call('c1')] },
    { seq: 3, role: 'tool', callId: 'c1', text: 'EXACT BYTES: 0xdeadbeef' },
    { seq: 4, role: 'assistant', text: 'done' }
  ]
  const replacement = {
    seq: 5,
    surfaceOp: { op: 'replace', startSeq: 2, endSeq: 4 },
    sourceEventSeqs: [2, 3, 4],
    ...eventOf({ seq: 5, role: 'user', text: '[context pruned: 3 messages]' })
  }
  const visible = [
    { seq: 1, role: 'user', text: 'task' },
    { seq: 5, role: 'user', text: '[context pruned: 3 messages]' }
  ]
  const session = sessionOf(visible, [...originals.map(eventOf), replacement])
  const state = freshState()
  const tool = createFhcxtTool({
    stateFor: () => state,
    adopt: async () => ({ ok: true }),
    options: { maxItemChars: 0 }
  })
  const exec = { agent: { session } }

  const missing = await tool.execute({ action: 'recall' }, exec)
  assert.equal(missing.ok, false)
  assert.match(missing.rendered, /pass range as \[\[fromSeq, toSeq\], \.\.\.\]/)

  const whole = await tool.execute({ action: 'recall', range: [[2, 4]] }, exec)
  assert.equal(whole.ok, true)
  assert.match(whole.rendered, /## seq 2 \[assistant\] \(fold 5\)/)
  assert.match(whole.rendered, /## seq 3 \[tool\] \(fold 5\)/)
  assert.match(whole.rendered, /## seq 4 \[assistant\] \(fold 5\)/)
  assert.match(whole.rendered, /- call c1 rg \{\}/)
  assert.match(whole.rendered, /EXACT BYTES: 0xdeadbeef/)
  assert.doesNotMatch(whole.rendered, /skipped:/)

  // Ranges are resolved in the given order and a seq already returned is not repeated.
  const multi = await tool.execute(
    {
      action: 'recall',
      range: [
        [3, 3],
        [2, 2],
        [2, 3]
      ]
    },
    exec
  )
  assert.equal(multi.ok, true)
  assert.match(multi.rendered, /## seq 3 \[tool\][\s\S]*## seq 2 \[assistant\]/)
  assert.equal(multi.rendered.match(/## seq 2 /g).length, 1)

  const skipped = await tool.execute({ action: 'recall', range: [[1, 3]] }, exec)
  assert.equal(skipped.ok, true)
  assert.match(skipped.rendered, /## seq 2 \[assistant\]/)
  assert.match(skipped.rendered, /skipped: not in any fold: 1$/)

  // Skipped seqs are grouped by reason and consecutive runs compressed into ranges.
  const grouped = await tool.execute(
    {
      action: 'recall',
      range: [
        [1, 1],
        [2, 4],
        [5, 5]
      ]
    },
    exec
  )
  assert.equal(grouped.ok, true)
  assert.match(grouped.rendered, /skipped: not in any fold: 1, 5$/)

  const onlySkipped = await tool.execute({ action: 'recall', range: [[1, 1]] }, exec)
  assert.equal(onlySkipped.ok, false)
  assert.match(onlySkipped.rendered, /recall refused: no items in range/)
  assert.match(onlySkipped.rendered, /not a replacement note's seq/)
  assert.match(onlySkipped.rendered, /skipped: not in any fold: 1/)

  const backwards = await tool.execute({ action: 'recall', range: [[4, 2]] }, exec)
  assert.equal(backwards.ok, false)
  assert.match(backwards.rendered, /backwards/)

  const malformed = await tool.execute({ action: 'recall', range: [2, 4] }, exec)
  assert.equal(malformed.ok, false)
  assert.match(malformed.rendered, /every range entry is \[fromSeq, toSeq\]/)
})

test('`recall` truncates at maxChars with an explicit marker and 0 is uncapped', async () => {
  const original = { seq: 2, role: 'assistant', text: 'x'.repeat(500) }
  const replacement = {
    seq: 3,
    surfaceOp: { op: 'replace', startSeq: 2, endSeq: 2 },
    sourceEventSeqs: [2],
    ...eventOf({ seq: 3, role: 'user', text: '[context pruned: 1 message]' })
  }
  const session = sessionOf([{ seq: 1, role: 'user', text: 'task' }], [eventOf(original), replacement])
  const state = freshState()
  const tool = createFhcxtTool({
    stateFor: () => state,
    adopt: async () => ({ ok: true }),
    options: { maxItemChars: 0, recallMaxChars: 100 }
  })
  const exec = { agent: { session } }
  const clipped = await tool.execute({ action: 'recall', range: [[2, 2]] }, exec)
  assert.match(clipped.rendered, /\[recall truncated: \d+ more characters/)
  assert.match(clipped.rendered, /narrow range or pass maxChars: 0/)
  const uncapped = await tool.execute({ action: 'recall', range: [[2, 2]], maxChars: 0 }, exec)
  assert.doesNotMatch(uncapped.rendered, /recall truncated/)
  assert.match(uncapped.rendered, /x{500}/)
  const bad = await tool.execute({ action: 'recall', range: [[2, 2]], maxChars: -1 }, exec)
  assert.equal(bad.ok, false)
  assert.match(bad.rendered, /maxChars must be a non-negative integer/)
})

test('`recall` compresses a consecutive run of skipped seqs into one range', async () => {
  const originals = [
    { seq: 5, role: 'assistant', text: 'folded a' },
    { seq: 6, role: 'assistant', text: 'folded b' }
  ]
  const replacement = {
    seq: 7,
    surfaceOp: { op: 'replace', startSeq: 5, endSeq: 6 },
    sourceEventSeqs: [5, 6],
    ...eventOf({ seq: 7, role: 'user', text: '[context pruned: 2 messages]' })
  }
  const unfolded = [1, 2, 3, 4].map(seq => ({ seq, role: 'user', text: `u${seq}` }))
  const session = sessionOf([], [...unfolded.map(eventOf), ...originals.map(eventOf), replacement])
  const tool = createFhcxtTool({
    stateFor: () => freshState(),
    adopt: async () => ({ ok: true }),
    options: { maxItemChars: 0 }
  })
  const result = await tool.execute({ action: 'recall', range: [[1, 7]] }, { agent: { session } })
  assert.equal(result.ok, true)
  assert.match(result.rendered, /skipped: not in any fold: 1-4, 7$/)
})

test('`recall` caches the fold index until the session log grows', async () => {
  const state = freshState()
  let reads = 0
  const events = [eventOf({ seq: 1, role: 'user', text: 'task' })]
  const session = {
    seq: 2,
    surface: { nodes: ['1'] },
    eventAt: seq => events.find(event => event.seq === Number(seq)),
    async readEvents(fromSeq, toSeqExclusive) {
      reads += 1
      return events.slice(fromSeq, toSeqExclusive)
    },
    deriveEventMessage: event => event.data.message
  }
  const tool = createFhcxtTool({
    stateFor: () => state,
    adopt: async () => ({ ok: true }),
    options: { maxItemChars: 0 }
  })
  const exec = { agent: { session } }
  await tool.execute({ action: 'recall', range: [[1, 1]] }, exec)
  await tool.execute({ action: 'recall', range: [[1, 1]] }, exec)
  assert.equal(reads, 1)
  events.push({
    seq: 2,
    surfaceOp: { op: 'replace', startSeq: 1, endSeq: 1 },
    sourceEventSeqs: [1],
    ...eventOf({ seq: 2, role: 'user', text: 'note' })
  })
  session.seq = 3
  const recalled = await tool.execute({ action: 'recall', range: [[1, 1]] }, exec)
  assert.equal(reads, 2)
  assert.match(recalled.rendered, /## seq 1 \[user\] \(fold 2\)/)
})

test('adopt commits a fold through the same seam a file edit uses', async () => {
  // The tool, the delegated plan and the file watcher all commit through this one function, so the
  // commit path is tested here rather than through any of its three callers.
  const dir = mkdtempSync(join(tmpdir(), 'fhcxt-'))
  const session = mutableSession(surface)
  const state = createState({
    path: join(dir, 'context.json'),
    workspace: dir,
    tokenMeter: null,
    sessionProjections: null,
    seq: 0
  })
  const { write } = createMirror({ debug: () => {} })
  const { adopt } = createCuration({
    options: { maxItemChars: 0 },
    debug: () => {},
    write,
    estimate: () => ({ contextTokens: 100 })
  })

  const view = buildItems(session, 0)
  const items = foldsToItems(view, [
    { start: 1, end: 2, from: 2, to: 3, fromBlock: 2, toBlock: 3, summary: 'next: x\nran rg' }
  ])
  const result = await adopt(session, state, JSON.stringify({ items }), 'tool')
  assert.equal(result.ok, true)
  assert.match(state.status.text, /^context edit applied: 1 change/)
  assert.equal(state.status.count, 1)
  // The baseline is re-armed: the recorded usage describes the request made before this edit.
  assert.equal(state.survey.baselineStale, true)
  assert.equal(state.survey.baselineTokens, null)
  assert.equal(state.surface.lastStepInput, 0)

  // The mirror is the post-edit surface: the span became one item, the rest kept their seqs.
  const written = JSON.parse(readFileSync(state.path, 'utf8'))
  // The document is `{ items }` alone: the prose header, the status line and the usage block were
  // paid for on every read of the file and no reader took any of them back.
  assert.deepEqual(Object.keys(written), ['items'])
  assert.equal(written.items.length, 4)
  // The span became one new item (seq 6) at the position it covered; the rest keep their ids.
  assert.deepEqual(
    written.items.map(item => item.seq),
    [1, 6, 4, 5]
  )
  assert.equal(state.surface.written, readFileSync(state.path, 'utf8'))

  // A plan whose ids the surface no longer holds is refused as text, and nothing is overwritten.
  const again = await adopt(session, state, JSON.stringify({ items }), 'tool')
  assert.equal(again.ok, false)
  assert.match(state.status.text, /^context edit not applied: /)
  assert.equal(JSON.parse(readFileSync(state.path, 'utf8')).items.length, 4)
})

test('a tool `apply` reports its own before -> after, and no survey line repeats it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fhcxt-'))
  const session = mutableSession(surface)
  const state = createState({
    path: join(dir, 'context.json'),
    workspace: dir,
    tokenMeter: null,
    sessionProjections: null,
    seq: 0
  })
  state.surface.lastStepInput = 66238
  const { write } = createMirror({ debug: () => {} })
  const { adopt } = createCuration({
    options: { maxItemChars: 0 },
    debug: () => {},
    write,
    estimate: () => ({ contextTokens: 11960 })
  })
  const view = buildItems(session, 0)
  const items = foldsToItems(view, [{ start: 1, end: 2, from: 2, to: 3, fromBlock: 2, toBlock: 3, summary: 'ran rg' }])
  const result = await adopt(session, state, JSON.stringify({ items }), 'tool')
  assert.equal(result.ok, true)
  // The reply itself carries both numbers: the survey line would be a second copy of them.
  // `after` is the calibrated ratio on the provider anchor: the folded 2000-char result shrinks the
  // surface model from 564.2 to 10.08 (the 19-char `<summary>` wrapper adds 5.32), so 66,238 × 10.08/564.2 = 1,183.
  assert.equal(state.status.text, 'context edit applied: 1 change, 66,238 -> 1,183 context tokens.')
  assert.equal(state.status.fresh, false)
  // The usage report that measures the edited surface records the size but publishes no status line.
  assert.deepEqual(state.status.resolveEdit(11960), { text: null })
  assert.equal(state.status.fresh, false)
  const options = { curateAtContext: 100000, curateSinceEdit: 0, curateRepeatSteps: 0, curateAimRatio: 0.125 }
  assert.equal(surveyText({ state, options }), null)
})

test('the apply reply prices `after` by the calibrated surface ratio, not the token meter heuristic', async () => {
  // The harness meter prices ASCII at 4 chars per token, so a large fold reported a post-edit size
  // ~19k tokens above what the provider then charged (27,801 reported, 8,695 real). The meter's
  // numbers must not reach the reply while the ratio is computable.
  const dir = mkdtempSync(join(tmpdir(), 'fhcxt-'))
  const session = mutableSession(surface)
  const state = createState({
    path: join(dir, 'context.json'),
    workspace: dir,
    tokenMeter: {
      measure: () => ({ totalTokens: 11960, surfaceTokens: 3000 }),
      contextPressure: () => ({ contextWindow: 128000 })
    },
    sessionProjections: null,
    seq: 0
  })
  state.surface.lastStepInput = 66238
  const { write } = createMirror({ debug: () => {} })
  const { adopt } = createCuration({ options: { maxItemChars: 0 }, debug: () => {}, write, estimate })
  const view = buildItems(session, 0)
  const items = foldsToItems(view, [{ start: 1, end: 2, from: 2, to: 3, fromBlock: 2, toBlock: 3, summary: 'ran rg' }])
  const result = await adopt(session, state, JSON.stringify({ items }), 'tool')
  assert.equal(result.ok, true)
  assert.equal(state.status.text, 'context edit applied: 1 change, 66,238 -> 1,183 context tokens.')
})

test('surfaceTokens prices ASCII at 0.28 and CJK at 1, tool-call arguments included', () => {
  assert.equal(surfaceTokens([]), 0)
  assert.equal(surfaceTokens([{ text: 'abcd'.repeat(25) }]), 100 * 0.28)
  assert.equal(surfaceTokens([{ text: '中'.repeat(100) }]), 100)
  // A bash call's command line lives in `toolCalls.arguments`, not in `text`.
  const callHeavy = [{ text: '', toolCalls: [{ name: 'rg', arguments: 'x'.repeat(1000) }] }]
  assert.ok(surfaceTokens(callHeavy) > surfaceTokens([{ text: '' }]), 'arguments must be priced')
})

test('a large CJK fold leaves no phantom tokens: `after` tracks the provider, not the heuristic', async () => {
  // The suno session: pre-edit surface 145,441 ASCII + 9,816 wide, post-edit 12,451 ASCII + 3,375
  // wide, provider anchor 65,107, real next request 8,695. The meter's heuristic answered 27,801.
  const dir = mkdtempSync(join(tmpdir(), 'fhcxt-'))
  const big = 'a'.repeat(140000) + '中'.repeat(9000)
  const kept = 'a'.repeat(12000) + '中'.repeat(3000)
  const session = mutableSession([
    { seq: 1, role: 'user', text: 'go' },
    { seq: 2, role: 'assistant', text: big },
    { seq: 3, role: 'user', text: 'later' }
  ])
  const state = createState({
    path: join(dir, 'context.json'),
    workspace: dir,
    tokenMeter: {
      measure: () => ({ totalTokens: 27801, surfaceTokens: 27801 }),
      contextPressure: () => ({ contextWindow: 128000 })
    },
    sessionProjections: null,
    seq: 0
  })
  state.surface.lastStepInput = 65107
  const { write } = createMirror({ debug: () => {} })
  const { adopt } = createCuration({ options: { maxItemChars: 0 }, debug: () => {}, write, estimate })
  const view = buildItems(session, 0)
  const items = foldsToItems(view, [{ start: 1, end: 1, from: 2, to: 2, fromBlock: 1, toBlock: 1, summary: kept }])
  const result = await adopt(session, state, JSON.stringify({ items }), 'tool')
  assert.equal(result.ok, true)
  const after = Number(state.status.text.match(/-> ([\d,]+) context tokens/)[1].replace(/,/g, ''))
  assert.ok(Math.abs(after - 8695) / 8695 < 0.03, `after ${after} must be within 3% of the 8,695 provider count`)
})

test('a file edit still announces its before -> after in the survey line', () => {
  const state = freshState()
  state.status.awaitEdit({ before: 66238, changes: 15, origin: 'file', folds: null, announce: false })
  assert.deepEqual(state.status.resolveEdit(11960), {
    text: 'context edit applied: 15 changes, 66,238 -> 11,960 context tokens.'
  })
  assert.equal(state.status.fresh, true)
  const options = { curateAtContext: 100000, curateSinceEdit: 0, curateRepeatSteps: 0, curateAimRatio: 0.125 }
  assert.equal(
    surveyText({ state, options }),
    'fhcxt status: context edit applied: 15 changes, 66,238 -> 11,960 context tokens.'
  )
})

test('itemTokens counts the arguments of a tool call, not only its text', () => {
  // `textOf` keeps text blocks only, so a `bash` call's command line lives in `toolCalls.arguments`.
  // Sizing by `text` alone read the surface ~1.4x smaller than the provider's own count, which made
  // `aim` look unreachable and put the biggest command lines outside `big:`.
  const callHeavy = {
    seq: 1,
    role: 'assistant',
    text: '',
    toolCalls: [{ id: 'c1', name: 'bash', arguments: JSON.stringify({ command: 'x'.repeat(4000) }) }]
  }
  assert.equal(approxTokens(callHeavy.text), 0)
  assert.ok(itemTokens(callHeavy) >= 1000, `arguments must be priced, got ${itemTokens(callHeavy)}`)
})

test('tailHint lists foldable runs between protected user messages', () => {
  // A suffix fold keeps the oldest blocks in the request and re-sends them every step, so a start
  // derived from the aim only buys one more survey line; a user message is never foldable, so it splits
  // the hint instead of being named as part of a range.
  const view = [
    { seq: 1, role: 'user', text: 'a'.repeat(4000) },
    { seq: 2, role: 'assistant', text: '', toolCalls: [call('c1')] },
    { seq: 3, role: 'tool', callId: 'c1', text: 'b'.repeat(4000) },
    { seq: 4, role: 'user', text: 'c'.repeat(4000) },
    { seq: 5, role: 'assistant', text: 'done' }
  ]
  assert.equal(tailHint(view), 'hint:folds=[[2,2,""],[4,4,""]]')
})

test('tailHint trims an empty block from a run endpoint but keeps one inside the span', () => {
  // A block whose items carry no text is the step in flight (reasoning plus a tool call, no text), so
  // a fold over it can only produce a placeholder summary; it is trimmed from the run's endpoints the
  // way a survey block is. Between two foldable blocks it stays inside the span and is swallowed
  // for free.
  const endpoint = [
    { seq: 1, role: 'assistant', text: 'a'.repeat(400), toolCalls: [call('c1')] },
    { seq: 2, role: 'tool', callId: 'c1', text: 'b'.repeat(400) },
    { seq: 3, role: 'assistant', text: '', toolCalls: [call('c2')] },
    { seq: 4, role: 'tool', callId: 'c2', text: '' }
  ]
  assert.equal(tailHint(endpoint), 'hint:folds=[[1,1,""]]')
  const middle = [
    ...endpoint,
    { seq: 5, role: 'assistant', text: 'c'.repeat(400), toolCalls: [call('c3')] },
    { seq: 6, role: 'tool', callId: 'c3', text: 'd'.repeat(400) }
  ]
  assert.equal(tailHint(middle), 'hint:folds=[[1,3,""]]')
})

test('tailHint names only spans the validator accepts', () => {
  // The step in flight: the model is calling this very tool, so its assistant item carries a call whose
  // result is not in the surface yet. Every span containing that block is pairing-illegal, so it splits
  // the run; a hint naming it would be refused by the validator it exists to satisfy.
  const inFlight = [
    { seq: 1, role: 'assistant', text: 'a'.repeat(400), toolCalls: [call('c1')] },
    { seq: 2, role: 'tool', callId: 'c1', text: 'b'.repeat(400) },
    { seq: 3, role: 'assistant', text: 'now surveying', toolCalls: [call('c2')] }
  ]
  assert.equal(tailHint(inFlight), 'hint:folds=[[1,1,""]]')
  const views = [
    inFlight,
    surface,
    instructionsView,
    [
      { seq: 1, role: 'user', text: 'a'.repeat(400) },
      { seq: 2, role: 'assistant', text: '', toolCalls: [call('c1')] },
      { seq: 3, role: 'tool', callId: 'c1', text: 'b'.repeat(400) },
      { seq: 4, role: 'assistant', text: 'tail', toolCalls: [call('c2')] },
      { seq: 5, role: 'tool', callId: 'c2', text: 'd'.repeat(400) }
    ]
  ]
  for (const view of views) {
    const hint = tailHint(view)
    if (hint === '') continue
    const table = blocks(view)
    for (const [from, to] of JSON.parse(hint.slice('hint:folds='.length))) {
      assert.equal(foldRangeProblem(table, from, to), undefined, `${hint} names an illegal span`)
    }
  }
})

test('tailHint never asks for a summary of a summary', () => {
  // The shape a second curation round has: every block between two user messages is the note the last
  // fold left. Those notes are already compressed, so naming them would spend an answer on a
  // second-generation summary that saves nothing; the run that holds only notes produces no hint.
  const note = { seq: 10, role: 'user', text: 'conclusions only', sourceKind: 'freehand-prune' }
  const view = [
    { seq: 1, role: 'user', text: 'first question' },
    note,
    { seq: 11, role: 'user', text: 'second question' },
    { seq: 12, role: 'assistant', text: 'a'.repeat(400), toolCalls: [call('c1')] },
    { seq: 13, role: 'tool', callId: 'c1', text: 'b'.repeat(400) }
  ]
  assert.equal(tailHint(view), 'hint:folds=[[4,4,""]]')
  // The mark comes from the host's `source.kind` stamp: a surface item carries no `replaces` field.
  assert.equal(blocks(view)[1].folded, true)
  assert.equal(tailHint([{ seq: 1, role: 'user', text: 'q' }, note, { seq: 11, role: 'user', text: 'q2' }]), '')
  // Between two foldable blocks the note stays inside the span: the fold subsumes it.
  const inside = [
    { seq: 1, role: 'assistant', text: 'a'.repeat(400), toolCalls: [call('c1')] },
    { seq: 2, role: 'tool', callId: 'c1', text: 'b'.repeat(400) },
    { seq: 10, role: 'user', text: 'older note', sourceKind: 'freehand-prune' },
    { seq: 12, role: 'assistant', text: 'c'.repeat(400), toolCalls: [call('c2')] },
    { seq: 13, role: 'tool', callId: 'c2', text: 'd'.repeat(400) }
  ]
  assert.equal(tailHint(inside), 'hint:folds=[[1,3,""]]')
})

test('contextBreakdown unwraps the projection envelope and rejects a bare read', () => {
  const wrapped = {
    getProjections: () => ({
      asOfSeq: 3,
      values: { contextBreakdown: { systemTokens: 11, toolsTokens: 22, messageTokens: 33 } },
      meta: {}
    })
  }
  assert.deepEqual(contextBreakdown({ seq: 3 }, wrapped), { systemTokens: 11, toolsTokens: 22, messageTokens: 33 })
  // The flat shape is the defect: `getProjections` always wraps, so a bare read yields undefined on
  // every step and `fixed=` plus the `fixed` term of `foldNeed` silently vanish.
  const flat = { getProjections: () => ({ contextBreakdown: { systemTokens: 1, toolsTokens: 2, messageTokens: 3 } }) }
  assert.equal(contextBreakdown({ seq: 3 }, flat), null)
  assert.equal(contextBreakdown({ seq: 3 }, null), null)
})

test('survey drops the fixed split: it prices what no edit can reach', () => {
  const state = freshState({ breakdown: { systemTokens: 1234, toolsTokens: 567 } })
  const text = renderSurvey({ session: sessionOf(surface), state })
  assert.doesNotMatch(text, /fixed=/)
})

test('withPrices writes the measured node prices into the items it prices', () => {
  const state = freshState({
    nodes: new Map([
      [3, 4321],
      [5, 1234]
    ])
  })
  // The block lines print no size, so the node price is pinned here: the survey line prices its view
  // with it before measuring, and a measured seq must keep the harness price over the heuristic.
  const bySeq = new Map(withPrices(surface, state.survey).map(item => [item.seq, item.tokens]))
  assert.equal(bySeq.get(3), 4321)
  assert.equal(bySeq.get(5), 1234)
})

test('resolveContextPath expands ~, keeps relative paths in the workspace, and scopes by session', () => {
  assert.equal(
    resolveContextPath('/w', '~/.dsh/fhcxt/context.json', 'abc', true),
    `${homedir()}/.dsh/fhcxt/abc/context.json`
  )
  assert.equal(resolveContextPath('/w', '.fhcxt/context.json', 'abc', true), '/w/.fhcxt/abc/context.json')
  assert.equal(resolveContextPath('/w', '.fhcxt/c-{sessionId}.json', 'abc', true), '/w/.fhcxt/c-abc.json')
  assert.equal(resolveContextPath('/w', '/abs/context.json', 'abc', false), '/abs/context.json')
  assert.equal(resolveContextPath('/w', '~/.dsh/context.json', 'abc', false), `${homedir()}/.dsh/context.json`)
})

// A workspace-instructions snapshot: the host re-sends the whole document, so a later one supersedes
// every earlier copy. `sourceKind` is the host's stamp, not a text pattern.
const instructionsView = [
  { seq: 1, role: 'user', text: 'AGENTS v1', sourceKind: 'agent-instructions', baseline: true },
  { seq: 2, role: 'user', text: 'do it', sourceKind: 'user' },
  { seq: 3, role: 'assistant', text: 'ok' },
  { seq: 4, role: 'user', text: 'AGENTS v2', sourceKind: 'agent-instructions', baseline: true },
  { seq: 5, role: 'assistant', text: 'after' }
]
const instructionsKnown = new Set([1, 2, 3, 4, 5])
const keepAllInstructions = { items: instructionsView.map(item => ({ seq: item.seq })) }

test('a superseded instruction snapshot is retired without being asked', () => {
  // Retiring an old copy is housekeeping, not a judgement: the prompt does not have to mention it, and
  // a model that kept the block in its file still gets it folded.
  const plan = planEdits({ view: instructionsView, document: keepAllInstructions, knownSeqs: instructionsKnown })
  assert.equal(plan.reject, undefined)
  assert.deepEqual(
    plan.ranges.map(range => [range.startSeq, range.endSeq, range.auto === true]),
    [[1, 1, true]]
  )
  // Nothing is retired until the snapshot in force has been read: before that, the old copy is the
  // instructions the model is working under.
  const unread = planEdits({
    view: instructionsView,
    document: keepAllInstructions,
    knownSeqs: new Set([1, 2, 3, 5])
  })
  assert.equal(unread.reject, undefined)
  assert.deepEqual(unread.ranges, [])
})

test('a per-file instruction update never displaces or retires the full baseline', () => {
  const updateText =
    '<system-reminder>\nUpdated instructions from: AGENTS.local.md\n\nThis file changed after it was loaded.\n</system-reminder>'
  const baselineText = intro =>
    `<system-reminder>\n${intro} The following workspace instructions may be relevant to your work.\n</system-reminder>`
  const view = [
    { seq: 1, role: 'user', text: baselineText(''), sourceKind: 'agent-instructions', baseline: true },
    { seq: 2, role: 'user', text: updateText, sourceKind: 'agent-instructions' },
    { seq: 3, role: 'assistant', text: 'work' },
    {
      seq: 4,
      role: 'user',
      text: baselineText(
        'This complete workspace instruction baseline replaces all earlier workspace instruction baselines.'
      ),
      sourceKind: 'agent-instructions',
      baseline: true
    },
    { seq: 5, role: 'assistant', text: 'tail' }
  ]
  assert.equal(instructionAuthority(view), 4)
  // Without seq 4 on the surface, the update still does not displace baseline 1.
  const beforeBaseline = view.slice(0, 3)
  assert.equal(instructionAuthority(beforeBaseline), 1)
  // An unread newest baseline leaves the old baseline and the per-file update untouched.
  const unread = planEdits({
    view,
    document: { items: view.map(item => ({ seq: item.seq })) },
    knownSeqs: new Set([1, 2, 3, 5])
  })
  assert.equal(unread.reject, undefined)
  assert.deepEqual(unread.ranges, [])
  // Once read, the newer baseline retires both the old baseline and the per-file update before it.
  const known = planEdits({
    view,
    document: { items: view.map(item => ({ seq: item.seq })) },
    knownSeqs: new Set(view.map(item => item.seq))
  })
  assert.equal(known.reject, undefined)
  assert.deepEqual(
    known.ranges.map(range => [range.seqs, range.auto]),
    [[[1, 2], true]]
  )
  // With only a baseline and a later per-file update, the update can be folded around the baseline.
  const foldUpdate = planEdits({
    view: beforeBaseline,
    document: { items: [{ seq: 1 }, { replaces: [2, 3], text: '<summary>AGENTS.local updated</summary>' }] },
    knownSeqs: new Set([1, 2, 3])
  })
  assert.equal(foldUpdate.reject, undefined)
  assert.deepEqual(
    foldUpdate.ranges.map(range => range.seqs),
    [[2, 3]]
  )
})

test('the instruction snapshot in force is neither folded nor rewritten', () => {
  const covered = planEdits({
    view: instructionsView,
    document: { items: [{ replaces: [3, 4], text: 'next: x' }, { seq: 1 }, { seq: 2 }, { seq: 5 }] },
    knownSeqs: instructionsKnown
  })
  assert.match(covered.reject, /covers item 4, the workspace instructions in force/)
  const rewritten = planEdits({
    view: instructionsView,
    document: { items: [{ seq: 1 }, { seq: 2 }, { seq: 3 }, { seq: 4, text: 'shortened' }, { seq: 5 }] },
    knownSeqs: instructionsKnown
  })
  assert.match(rewritten.reject, /item 4 is the workspace instructions in force/)
})

test('a delegated plan and the tool apply both refuse the instruction snapshot in force', () => {
  const plan = parseCurationPlan(JSON.stringify({ folds: [{ from: 4, to: 4, summary: 'next: x' }] }), instructionsView)
  assert.match(plan.reject, /covers item 4, the workspace instructions in force/)
  // The delegate cannot see the validator, so the listing carries the mark it has to respect.
  const prompt = curationPrompt(instructionsView, {})
  assert.match(prompt, /^#4 user instructions /m)
})

test('tailHint does not cross the instruction snapshot in force', () => {
  // A hint naming a span across the protected block would be refused by the validator, which is the
  // one round trip the hint exists to save. The superseded copy in block 1 is a plugin note too, and
  // `planEdits` retires it without being asked, so the hint does not spend an entry on it either.
  assert.equal(tailHint(instructionsView), 'hint:folds=[[3,3,""],[5,5,""]]')
})

test('survey marks the instruction snapshot in force', () => {
  const text = renderSurvey({
    session: sessionOf(instructionsView),
    state: freshState(),
    options: { maxItemChars: 0 }
  })
  assert.match(text, /^#4 4 instructions AGENTS v2$/m)
  assert.match(text, /^#1 1 summary AGENTS v1$/m)
})

test('a retired instruction snapshot is committed as the plugin`s own collapse', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fhcxt-'))
  const session = mutableSession(instructionsView)
  const state = createState({
    path: join(dir, 'context.json'),
    workspace: dir,
    tokenMeter: null,
    sessionProjections: null,
    seq: 0
  })
  const { write } = createMirror({ debug: () => {} })
  const { adopt } = createCuration({
    options: { maxItemChars: 0 },
    debug: () => {},
    write,
    estimate: () => ({ contextTokens: 100 })
  })
  const view = buildItems(session, 0)
  const items = view.map(item => ({ seq: item.seq }))
  const result = await adopt(session, state, JSON.stringify({ items }), 'tool')
  assert.equal(result.ok, true)
  // The old copy is gone from the mirror and the snapshot in force is still there.
  const written = JSON.parse(readFileSync(state.path, 'utf8'))
  const texts = written.items.map(item => item.text ?? '')
  assert.equal(
    texts.some(text => text.includes('AGENTS v1')),
    false
  )
  assert.equal(
    texts.some(text => text.includes('AGENTS v2')),
    true
  )
  const last = session.eventAt(session.seq - 1).data
  const source = last.source ?? last.message.source
  assert.equal(source.kind, 'freehand-collapse')
})

// The host re-sends a skill invocation and a runtime-context block whole too, and the newest copy of
// each supersedes the older ones. A skill is kept as its name and one-line description: its text is
// dead weight the moment it is consumed, but which skill was loaded and what it was for is worth a line.
const skillText = name =>
  `<skill_content name="${name}">\n<skill_instructions>\n# Domain modeling\n\nResolve the domain vocabulary before touching code.\n\nMore detail.\n</skill_instructions>\n</skill_content>`
const snapshotView = [
  { seq: 1, role: 'user', text: 'AGENTS v1', sourceKind: 'agent-instructions', baseline: true },
  {
    seq: 2,
    role: 'user',
    text: skillText('domain-modeling'),
    sourceKind: 'skill-invocation',
    skillName: 'domain-modeling'
  },
  {
    seq: 3,
    role: 'user',
    text: skillText('domain-modeling'),
    sourceKind: 'skill-invocation',
    skillName: 'domain-modeling'
  },
  { seq: 4, role: 'user', text: 'runtime 1', sourceKind: 'runtime-context' },
  { seq: 5, role: 'user', text: 'runtime 2', sourceKind: 'runtime-context' },
  { seq: 6, role: 'user', text: 'AGENTS v2', sourceKind: 'agent-instructions', baseline: true },
  { seq: 7, role: 'assistant', text: 'after' }
]
const snapshotKnown = new Set([1, 2, 3, 4, 5, 6, 7])
const keepAllSnapshots = { items: snapshotView.map(item => ({ seq: item.seq })) }

test('every snapshot kind keeps its newest copy, and a skill keeps its name and one line', () => {
  const plan = planEdits({ view: snapshotView, document: keepAllSnapshots, knownSeqs: snapshotKnown })
  assert.equal(plan.reject, undefined)
  assert.deepEqual(
    plan.ranges.map(range => [range.startSeq, range.endSeq, range.text, range.auto === true]),
    [
      [1, 2, '', true],
      [3, 3, 'skill: domain-modeling — Resolve the domain vocabulary before touching code.', true],
      [4, 4, '', true]
    ]
  )
  // Nothing is retired while the newest copy of that kind is unread: the older copy is what the model
  // is working under until then. A skill whose name the host did not stamp is kept whole.
  const unread = planEdits({ view: snapshotView, document: keepAllSnapshots, knownSeqs: new Set([1, 2, 4, 7]) })
  assert.equal(unread.reject, undefined)
  assert.deepEqual(unread.ranges, [])
  const unnamed = [
    { seq: 1, role: 'user', text: 'skill body', sourceKind: 'skill-invocation' },
    { seq: 2, role: 'assistant', text: 'after' }
  ]
  const unnamedPlan = planEdits({
    view: unnamed,
    document: { items: [{ seq: 1 }, { seq: 2 }] },
    knownSeqs: new Set([1, 2])
  })
  assert.deepEqual(unnamedPlan.ranges, [])
  // A skill with no description in its text leaves its name alone rather than an empty dash.
  const bare = [
    { seq: 1, role: 'user', text: '# Domain modeling\n', sourceKind: 'skill-invocation', skillName: 'domain-modeling' },
    { seq: 2, role: 'assistant', text: 'after' }
  ]
  const barePlan = planEdits({
    view: bare,
    document: { items: [{ seq: 1 }, { seq: 2 }] },
    knownSeqs: new Set([1, 2])
  })
  assert.deepEqual(
    barePlan.ranges.map(range => range.text),
    ['skill: domain-modeling']
  )
})

test('a snapshot being retired is not rewritten in place', () => {
  // The auto range replaces the whole block, so an in-place edit would write the same seq twice and
  // the model's text would be overwritten anyway.
  const plan = planEdits({
    view: instructionsView,
    document: { items: [{ seq: 1, text: 'shortened' }, { seq: 2 }, { seq: 3 }, { seq: 4 }, { seq: 5 }] },
    knownSeqs: instructionsKnown
  })
  assert.equal(plan.reject, undefined)
  assert.deepEqual(plan.edits, [])
  assert.deepEqual(
    plan.ranges.map(range => [range.startSeq, range.endSeq, range.auto === true]),
    [[1, 1, true]]
  )
})

test('a skill description is the first sentence under its heading, capped', () => {
  const skillNote = text => {
    const view = [
      { seq: 1, role: 'user', text, sourceKind: 'skill-invocation', skillName: 'x' },
      { seq: 2, role: 'assistant', text: 'after' }
    ]
    const plan = planEdits({
      view,
      document: { items: [{ seq: 1 }, { seq: 2 }] },
      knownSeqs: new Set([1, 2])
    })
    return plan.ranges[0].text
  }
  // Without `<skill_instructions>` the resources block and the markup lines are dropped, not quoted.
  const resourcesOnly =
    '<skill_content name="x">\n<skill_resources>\nBase directory for this skill: /a/b\n</skill_resources>\n# Title\n\nResolve the vocabulary first. Then more.\n</skill_content>'
  assert.equal(skillNote(resourcesOnly), 'skill: x — Resolve the vocabulary first.')
  // A note stays in the request for the rest of the session, so a paragraph without a stop is cut.
  const note = skillNote(`# T\n\n${'A very long sentence without a stop '.repeat(20)}\n`)
  assert.equal(note.length, 'skill: x — '.length + 160)
  assert.ok(note.endsWith('…'))
})

test('a retired snapshot leaves the plugin`s own line, a skill its name', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fhcxt-'))
  const session = mutableSession(snapshotView)
  const state = createState({
    path: join(dir, 'context.json'),
    workspace: dir,
    tokenMeter: null,
    sessionProjections: null,
    seq: 0
  })
  const { write } = createMirror({ debug: () => {} })
  const { adopt } = createCuration({
    options: { maxItemChars: 0 },
    debug: () => {},
    write,
    estimate: () => ({ contextTokens: 100 })
  })
  const result = await adopt(session, state, JSON.stringify(keepAllSnapshots), 'tool')
  assert.equal(result.ok, true)
  const written = JSON.parse(readFileSync(state.path, 'utf8'))
  const texts = written.items.map(item => item.text ?? '')
  assert.equal(
    texts.some(text => text.includes('skill body')),
    false
  )
  assert.ok(texts.includes('skill: domain-modeling — Resolve the domain vocabulary before touching code.'))
  assert.equal(
    texts.some(text => text.includes('superseded snapshot retired')),
    false
  )
  assert.equal(texts.filter(text => text === '').length, 2)
  assert.ok(texts.some(text => text.includes('runtime 2')))
  const auto = session.eventAt(session.seq - 3).data
  assert.match((auto.source ?? auto.message.source).summary, /retired by the plugin/)
})

test('the tool apply refuses a fold over the instruction snapshot in force', async () => {
  const state = freshState()
  const tool = createFhcxtTool({
    stateFor: () => state,
    adopt: async () => ({ ok: true }),
    options: { maxItemChars: 0 }
  })
  const exec = { agent: { session: sessionOf(instructionsView) } }
  const covered = await tool.execute({ action: 'apply', folds: [[4, 4, 'next: x']] }, exec)
  assert.equal(covered.ok, false)
  assert.match(covered.rendered, /fold #4-#4 \(covers block #4, the workspace instructions in force/)
  assert.match(covered.rendered, /5 blocks/)
})

test('a firing survey line carries the survey table after the trigger, and a silent step appends nothing', async () => {
  // The step that fires folds from the block map it was given: the table the model would have had to
  // ask for arrives inside the same survey block, so the trigger needs no `survey` round trip.
  const items = [
    { seq: 1, role: 'user', text: 'go' },
    { seq: 2, role: 'assistant', text: 'a'.repeat(2000), toolCalls: [call('c1')] },
    { seq: 3, role: 'tool', callId: 'c1', text: 'b'.repeat(2000) }
  ]
  const drive = async (tokens, overrides = {}) => {
    const state = freshState({ tokens })
    state.surface.view = buildItems(mutableSession(items), 0)
    const appended = []
    const session = mutableSession(items)
    const append = session.append
    session.append = (type, data, options) => {
      appended.push({ type, data })
      return append(type, data, options)
    }
    const hook = createStepHook({
      options: { ...DEFAULTS, curateAtContext: 100, maxItemChars: 0, ...overrides },
      debugOn: false,
      debug: () => {},
      stateFor: () => state,
      write: () => {},
      adopt: async () => ({ ok: true }),
      curate: async () => ({}),
      registerFhcxt: () => {}
    })
    await hook({ agent: { session }, turn: 1, step: 2 }, async () => ({ kind: 'ok', messages: [] }))
    return appended
  }

  const firing = await drive(5000)
  assert.equal(firing.length, 1)
  const text = firing[0].data.content[0].text
  assert.equal(firing[0].data.source.kind, 'fhcxt-survey')
  assert.match(text, /^Call fhcxt apply at next step \| over budget\n/)
  assert.doesNotMatch(text, /blocks=/)
  assert.match(text, /\nhint:folds=/)

  // Silence: no trigger and no status, so the step appends nothing and pays for no table.
  assert.deepEqual(await drive(5000, { curateAtContext: 0, curateSinceEdit: 0 }), [])
})

test('a delivered survey table arms the gate: only fhcxt runs until the fold lands', async () => {
  // The table is the one input a fold needs, so a step spent on another tool pays another cache break
  // for a table that goes stale meanwhile. The refusal carries the size so the retry needs no survey.
  // `fhcxt` itself is never refused: a stale `apply` answers with `run fhcxt survey before retrying`,
  // so blocking that survey would leave the model no legal call.
  const state = freshState({ tokens: 5000 })
  const gate = state.table
  assert.equal(gate.toolRefusal('read_file'), null)
  gate.delivered(true)
  assert.equal(gate.toolRefusal('fhcxt'), null)
  const denied = gate.toolRefusal('read_file')
  assert.equal(denied, 'only fhcxt may run: call fhcxt apply with the hint:folds entries')
  gate.turnStarted()
  assert.equal(gate.toolRefusal('read_file'), null)
})

test('a delivered survey table stays on the surface until its apply lands', async () => {
  // The gate still refuses other tools while the model owes an `apply`. Retiring the table at the
  // next step left the model with the obligation and no block numbers to act on: it called `bash`,
  // was refused, and needed a second `survey` before it could fold.
  const items = [
    { seq: 1, role: 'user', text: 'go' },
    { seq: 2, role: 'assistant', text: 'a'.repeat(2000), toolCalls: [call('c1')] },
    { seq: 3, role: 'tool', callId: 'c1', text: 'b'.repeat(2000) }
  ]
  const state = freshState({ tokens: 5000 })
  state.surface.view = buildItems(mutableSession(items), 0)
  const session = mutableSession(items)
  const appended = []
  const append = session.append
  session.append = (type, data, options) => {
    appended.push({ type, data })
    return append(type, data, options)
  }
  const hook = createStepHook({
    options: { ...DEFAULTS, curateAtContext: 100, curateSinceEdit: 0, curateRepeatSteps: 1, maxItemChars: 0 },
    debugOn: false,
    debug: () => {},
    stateFor: () => state,
    write: () => {},
    adopt: async () => ({ ok: true }),
    curate: async () => ({}),
    registerFhcxt: () => {}
  })
  const isRetirement = entry => entry.data?.source?.kind === 'freehand-collapse'

  await hook({ agent: { session }, turn: 1, step: 2 }, async () => ({ kind: 'ok', messages: [] }))
  assert.equal(state.table.owed(), true)
  const surveyTables = () =>
    appended.filter(entry => String(entry.data?.content?.[0]?.text ?? '').startsWith('Call fhcxt apply')).length
  assert.equal(surveyTables(), 1)
  await hook({ agent: { session }, turn: 1, step: 3 }, async () => ({ kind: 'ok', messages: [] }))
  assert.equal(appended.some(isRetirement), false)
  assert.equal(surveyTables(), 1)

  state.table.turnStarted()
  await hook({ agent: { session }, turn: 1, step: 4 }, async () => ({ kind: 'ok', messages: [] }))
  assert.equal(appended.some(isRetirement), true)
  assert.equal(surveyTables(), 2)
})

test('a committed edit does not let the pre-edit usage back into the survey size', async () => {
  // The assistant call that carried `apply` is logged with the old request's usage before `adopt`
  // returns. Rescanning it printed `request=132k` on a 3.7k surface and fired another survey.
  const dir = mkdtempSync(join(tmpdir(), 'fhcxt-'))
  const session = mutableSession(surface)
  const state = createState({
    path: join(dir, 'context.json'),
    workspace: dir,
    tokenMeter: null,
    sessionProjections: null,
    seq: 0
  })
  state.surface.lastStepInput = 131738
  const { write } = createMirror({ debug: () => {} })
  const { adopt } = createCuration({
    options: { maxItemChars: 0 },
    debug: () => {},
    write,
    estimate: () => ({ contextTokens: 3700 })
  })
  const view = buildItems(session, 0)
  const items = foldsToItems(view, [{ start: 1, end: 2, from: 2, to: 3, fromBlock: 2, toBlock: 3, summary: 'ran rg' }])
  session.append('assistant/message', {
    message: { role: 'assistant', content: [] },
    usage: { inputTokens: 4707, cacheReadTokens: 126208 }
  })

  assert.equal((await adopt(session, state, JSON.stringify({ items }), 'tool')).ok, true)
  assert.equal(state.surface.lastStepInput, 0)
  assert.equal(state.surface.scannedSeq, session.seq)
  scanUsage(session, state)
  assert.equal(state.surface.lastStepInput, 0)
})

test('a stale apply tells the model to survey and that survey is still callable', async () => {
  // The deadlock this guards: a committed apply renumbers the table, a retry with the old numbers is
  // refused with `run fhcxt survey before retrying`, and that refusal left the gate armed. Refusing
  // the survey too made every call illegal — the model had no move the plugin would accept.
  const state = freshState({ tokens: 5000 })
  const session = mutableSession(surface)
  const tool = createFhcxtTool({
    stateFor: () => state,
    adopt: async () => ({ ok: true }),
    options: { ...DEFAULTS, maxItemChars: 0 }
  })
  const exec = { agent: { session } }
  const surveyed = await tool.execute({ action: 'survey' }, exec)
  assert.match(surveyed.rendered, /\nhint:folds=/)
  const applied = await tool.execute({ action: 'apply', folds: [[2, 2, 'note']] }, exec)
  assert.equal(applied.ok, true)
  const retried = await tool.execute({ action: 'apply', folds: [[3, 3, 'again']] }, exec)
  assert.equal(retried.ok, false)
  assert.match(retried.rendered, /run fhcxt survey before retrying/)
  assert.equal(state.table.toolRefusal('fhcxt'), null)
})

test('a freshly injected survey table clears the renumbering guard, so the first apply is not refused', async () => {
  // The model never applied against this table: the guard came from an earlier turn's committed fold
  // and survived because only a `survey` call cleared it. The injected table is the same read, so the
  // apply that follows it must resolve against the numbers it printed.
  const items = [
    { seq: 1, role: 'user', text: 'go' },
    { seq: 2, role: 'assistant', text: 'a'.repeat(2000), toolCalls: [call('c1')] },
    { seq: 3, role: 'tool', callId: 'c1', text: 'b'.repeat(2000) },
    { seq: 4, role: 'user', text: 'later' }
  ]
  const state = freshState({ tokens: 5000 })
  state.table.foldCommitted()
  const session = mutableSession(items)
  state.surface.view = buildItems(session, 0)
  const hook = createStepHook({
    options: { ...DEFAULTS, curateAtContext: 100, maxItemChars: 0 },
    debugOn: false,
    debug: () => {},
    stateFor: () => state,
    write: () => {},
    adopt: async () => ({ ok: true }),
    curate: async () => ({}),
    registerFhcxt: () => {}
  })
  await hook({ agent: { session }, turn: 1, step: 2 }, async () => ({ kind: 'ok', messages: [] }))
  assert.equal(state.table.staleRefusal(), null)
})

test('survey arms the gate and a committed apply releases it', async () => {
  const state = freshState({ tokens: 5000 })
  const session = mutableSession(surface)
  const tool = createFhcxtTool({
    stateFor: () => state,
    adopt: async () => ({ ok: true }),
    options: { ...DEFAULTS, maxItemChars: 0 }
  })
  const exec = { agent: { session } }
  const surveyed = await tool.execute({ action: 'survey' }, exec)
  assert.match(surveyed.rendered, /\nhint:folds=/)
  assert.equal(state.table.owed(), true)
  const applied = await tool.execute({ action: 'apply', folds: [[2, 2, 'note']] }, exec)
  assert.equal(applied.ok, true)
  assert.equal(state.table.owed(), false)
})

test('the pre-step hook retires the survey lines already on the surface before injecting', async () => {
  // Left to `apply`, an ignored trigger would pile up one full survey table per firing step: the
  // plugin's own lines are dead weight the moment they have been read, so they go on the next step.
  const items = [
    { seq: 1, role: 'user', text: 'go' },
    { seq: 2, role: 'assistant', text: 'a'.repeat(2000), toolCalls: [call('c1')] },
    { seq: 3, role: 'tool', callId: 'c1', text: 'b'.repeat(2000) },
    { seq: 4, role: 'user', text: '<fhcxt-reminder>\nuse fhcxt to compress now | over budget\n</fhcxt-reminder>' }
  ]
  const state = freshState({ tokens: 5000 })
  state.surface.view = buildItems(mutableSession(items), 0)
  const session = mutableSession(items)
  const appended = []
  const append = session.append
  session.append = (type, data, options) => {
    appended.push({ type, data })
    return append(type, data, options)
  }
  const hook = createStepHook({
    options: { ...DEFAULTS, curateAtContext: 100, maxItemChars: 0 },
    debugOn: false,
    debug: () => {},
    stateFor: () => state,
    write: () => {},
    adopt: async () => ({ ok: true }),
    curate: async () => ({}),
    registerFhcxt: () => {}
  })
  await hook({ agent: { session }, turn: 2, step: 2 }, async () => ({ kind: 'ok', messages: [] }))
  const texts = appended.map(entry => entry.data?.content?.[0]?.text ?? '')
  assert.ok(appended.some(entry => entry.data?.source?.kind === 'freehand-collapse'))
  assert.equal(
    texts.some(text => text.includes('survey retired')),
    false
  )
  // The fresh table is injected in the same step, and the gate is armed because it has a fold span.
  assert.ok(texts.some(text => text.startsWith('Call fhcxt apply at next step') && text.includes('hint:folds=')))
  assert.equal(state.table.owed(), true)
})

test('the pre-step retires superseded instructions when a fresh baseline arrives after apply', async () => {
  const items = [
    { seq: 1, role: 'user', text: 'BASELINE V1', sourceKind: 'agent-instructions', baseline: true },
    {
      seq: 2,
      role: 'user',
      text: '<system-reminder>\nUpdated instructions from: AGENTS.local.md\n</system-reminder>',
      sourceKind: 'agent-instructions'
    },
    { seq: 3, role: 'user', text: 'keep me', sourceKind: 'user' }
  ]
  const session = mutableSession(items)
  const state = freshState()
  state.surface.view = buildItems(session, 0)
  let writtenItems = null
  const hook = createStepHook({
    options: { ...DEFAULTS, survey: false },
    debugOn: false,
    debug: () => {},
    stateFor: () => state,
    write: (s, nextItems) => {
      writtenItems = nextItems
      s.surface.view = nextItems
    },
    adopt: async () => ({ ok: true }),
    curate: async () => ({}),
    registerFhcxt: () => {}
  })
  await hook({ agent: { session }, turn: 1, step: 2 }, async () => ({
    kind: 'enter',
    messages: [
      {
        role: 'user',
        content: [{ type: 'text', text: 'BASELINE V2' }],
        source: { kind: 'agent-instructions', form: 'instructions', baseline: true }
      }
    ]
  }))
  const remainingText = buildItems(session, 0)
    .map(item => item.text)
    .join('\n')
  assert.equal(remainingText.includes('Updated instructions'), false)
  assert.equal(remainingText.includes('BASELINE V1'), false)
  assert.equal(remainingText.includes('keep me'), true)
  assert.ok(writtenItems !== null)
  assert.equal(
    writtenItems.some(item => item.text.includes('Updated instructions')),
    false
  )
})

test('instruction retirement never swallows a hidden system node between stale items', async () => {
  const items = [
    { seq: 1, role: 'user', text: 'BASELINE V1', sourceKind: 'agent-instructions', baseline: true },
    { seq: 2, role: 'system', text: 'LIVE SYSTEM UPDATE' },
    { seq: 3, role: 'user', text: 'Updated instructions from: AGENTS.local.md', sourceKind: 'agent-instructions' },
    { seq: 4, role: 'user', text: 'keep me', sourceKind: 'user' }
  ]
  const session = mutableSession(items)
  const state = freshState()
  state.surface.view = buildItems(session, 0)
  const hook = createStepHook({
    options: { ...DEFAULTS, survey: false },
    debugOn: false,
    debug: () => {},
    stateFor: () => state,
    write: (s, nextItems) => {
      s.surface.view = nextItems
    },
    adopt: async () => ({ ok: true }),
    curate: async () => ({}),
    registerFhcxt: () => {}
  })
  await hook({ agent: { session }, turn: 1, step: 2 }, async () => ({
    kind: 'enter',
    messages: [
      {
        role: 'user',
        content: [{ type: 'text', text: 'BASELINE V2' }],
        source: { kind: 'agent-instructions', baseline: true }
      }
    ]
  }))
  assert.ok(session.surface.nodes.map(Number).includes(2))
  assert.equal(session.deriveEventMessage(session.eventAt(2)).content[0].text, 'LIVE SYSTEM UPDATE')
  assert.equal(session.surface.nodes.map(Number).includes(1), false)
  assert.equal(session.surface.nodes.map(Number).includes(3), false)
})

test('a refused instruction retirement does not throw out of pre-step', async () => {
  const items = [
    { seq: 1, role: 'user', text: 'Updated instructions from: AGENTS.local.md', sourceKind: 'agent-instructions' },
    { seq: 2, role: 'user', text: 'keep me', sourceKind: 'user' }
  ]
  const session = mutableSession(items)
  session.append = () => {
    throw new Error('surface replacement refused')
  }
  const state = freshState()
  state.surface.view = buildItems(session, 0)
  const hook = createStepHook({
    options: { ...DEFAULTS, survey: false },
    debugOn: false,
    debug: () => {},
    stateFor: () => state,
    write: (s, nextItems) => {
      s.surface.view = nextItems
    },
    adopt: async () => ({ ok: true }),
    curate: async () => ({}),
    registerFhcxt: () => {}
  })
  const decision = await hook({ agent: { session }, turn: 1, step: 2 }, async () => ({
    kind: 'enter',
    messages: [
      {
        role: 'user',
        content: [{ type: 'text', text: 'BASELINE V2' }],
        source: { kind: 'agent-instructions', baseline: true }
      }
    ]
  }))
  assert.equal(decision.kind, 'enter')
})

test('the old reminder config key still selects the survey line and never stays on the options', () => {
  const old = resolveOptions({ reminder: false }, () => {})
  assert.equal(old.survey, false)
  assert.equal('reminder' in old, false)
  const both = resolveOptions({ reminder: false, survey: true }, () => {})
  assert.equal(both.survey, true)
  assert.equal('reminder' in both, false)
  assert.equal(resolveOptions({}, () => {}).survey, DEFAULTS.survey)
})

test('a committed fold summary is wrapped in <summary> so it never reads as the user', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fhcxt-'))
  const session = mutableSession(surface)
  const state = createState({
    path: join(dir, 'context.json'),
    workspace: dir,
    tokenMeter: null,
    sessionProjections: null,
    seq: 0
  })
  const { write } = createMirror({ debug: () => {} })
  const { adopt } = createCuration({
    options: { maxItemChars: 0 },
    debug: () => {},
    write,
    estimate: () => ({ contextTokens: 100 })
  })
  const view = buildItems(session, 0)
  const items = foldsToItems(view, [{ start: 1, end: 2, from: 2, to: 3, fromBlock: 2, toBlock: 3, summary: 'ran rg' }])
  const result = await adopt(session, state, JSON.stringify({ items }), 'tool')
  assert.equal(result.ok, true)
  const notes = buildItems(session, 0).filter(item => item.sourceKind === 'freehand-prune')
  assert.deepEqual(
    notes.map(note => note.text),
    ['<summary>ran rg</summary>']
  )
})

test('an in-place rewrite and an added item are not tagged, only the fold summary is', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fhcxt-'))
  const items = [
    { seq: 1, role: 'user', text: 'go' },
    { seq: 2, role: 'assistant', text: '', toolCalls: [call('c1')] },
    { seq: 3, role: 'tool', callId: 'c1', text: 'x'.repeat(2000) },
    { seq: 4, role: 'user', text: 'old note', sourceKind: 'freehand-prune' },
    { seq: 5, role: 'assistant', text: 'done' }
  ]
  const session = mutableSession(items)
  const state = createState({
    path: join(dir, 'context.json'),
    workspace: dir,
    tokenMeter: null,
    sessionProjections: null,
    seq: 0
  })
  const { write } = createMirror({ debug: () => {} })
  const { adopt } = createCuration({
    options: { maxItemChars: 0 },
    debug: () => {},
    write,
    estimate: () => ({ contextTokens: 100 })
  })
  const document = {
    items: [
      { seq: 1 },
      { replaces: [2, 3], text: 'fold summary' },
      { seq: 4, text: 'new note' },
      { seq: 5 },
      { role: 'user', text: 'added note' }
    ]
  }
  const result = await adopt(session, state, JSON.stringify(document), 'tool')
  assert.equal(result.ok, true)
  const texts = buildItems(session, 0).map(item => item.text)
  assert.ok(texts.includes('<summary>fold summary</summary>'))
  assert.ok(texts.includes('new note'))
  assert.ok(texts.includes('added note'))
})

test('a committed apply names the last user utterance to continue', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fhcxt-'))
  const items = [
    { seq: 1, role: 'user', text: 'first question' },
    { seq: 2, role: 'assistant', text: '', toolCalls: [call('c1')] },
    { seq: 3, role: 'tool', callId: 'c1', text: 'out' },
    { seq: 4, role: 'user', text: 'latest question' },
    { seq: 5, role: 'assistant', text: 'done' }
  ]
  const session = mutableSession(items)
  const state = createState({
    path: join(dir, 'context.json'),
    workspace: dir,
    tokenMeter: null,
    sessionProjections: null,
    seq: 0
  })
  const { write } = createMirror({ debug: () => {} })
  const { adopt } = createCuration({
    options: { maxItemChars: 0 },
    debug: () => {},
    write,
    estimate: () => ({ contextTokens: 100 })
  })
  const tool = createFhcxtTool({
    stateFor: () => state,
    adopt,
    options: { maxItemChars: 0 }
  })
  const result = await tool.execute({ action: 'apply', folds: [[2, 2, 'conclusion']] }, { agent: { session } })
  assert.equal(result.ok, true)
  assert.match(result.rendered, /\nContinue user's last request: latest question$/)
})

test('the plugin registers its context-management rule on the system prompt once the service is up', () => {
  const sections = []
  const handlers = new Map()
  let service
  const ctx = {
    get: name => (name === 'systemPrompt' ? service : undefined),
    on: (name, handler) => {
      handlers.set(name, handler)
      return () => {}
    }
  }
  apply(ctx)
  assert.equal(sections.length, 0)
  service = {
    section: section => {
      sections.push(section)
      return () => {}
    }
  }
  handlers.get('agent/created')()
  handlers.get('agent/created')()
  assert.equal(sections.length, 1)
  const [section] = sections
  assert.equal(section.name, 'freehand:context')
  assert.equal(section.order, 100)
  assert.equal(section.interpolate, false)
  assert.match(section.text, /<summary>/)
  assert.match(section.text, /Use fhcxt when it is injected automatically/)
  assert.match(section.text, /After apply completes, continue the user's task instead of stopping/)
})
