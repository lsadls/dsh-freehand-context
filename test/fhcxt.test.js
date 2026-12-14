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
import { fileURLToPath } from 'node:url'
import { readFileSync, mkdtempSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  blockRanges,
  foldsToItems,
  planEdits,
  validateSummary,
  approxTokens,
  itemTokens,
  isMeterItem,
  tailHint,
  renderSurvey,
  resolveContextPath,
  createFhcxtTool,
  meterText,
  parseCurationPlan,
  curationPrompt,
  contextBreakdown,
  withPrices
} from '../index.js'
import { buildItems } from '../lib/surface.js'
import { createState } from '../lib/state.js'
import { createCuration, record } from '../lib/curation.js'
import { createMirror } from '../lib/mirror.js'

// The summary check resolves body paths against a workspace, so the tests pin it to the
// repository root instead of the runner's cwd: a bare file name is checked for existence there, and
// the test must not pass or fail on where `node --test` was invoked from.
const repoRoot = fileURLToPath(new URL('../../', import.meta.url))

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
  state.meter.tokens = tokens
  state.meter.nodes = nodes
  state.meter.breakdown = breakdown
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
  assert.deepEqual(paired[1], { start: 1, end: 2, meter: false })

  const broken = blockRanges([
    { seq: 1, role: 'assistant', text: '', toolCalls: [call('c1')] },
    { seq: 2, role: 'tool', callId: 'other', text: 'not mine' }
  ])
  assert.equal(broken.length, 2)
})

test('blockRanges flags a meter line but not ordinary user text', () => {
  assert.equal(isMeterItem({ seq: 1, role: 'user', text: 'CURATE NOW over budget: x' }), true)
  assert.equal(isMeterItem({ seq: 2, role: 'user', text: 'go' }), false)
  assert.equal(isMeterItem({ seq: 3, role: 'assistant', text: 'CURATE NOW x' }), false)
  assert.deepEqual(blockRanges([{ seq: 1, role: 'user', text: 'CURATE status: ok' }]), [
    { start: 0, end: 0, meter: true }
  ])
})

test('the notice head is a meter line, so it is never counted as evidence', () => {
  // The notice is an instruction, not a bare tool name; a regex anchored on a colon missed every
  // notice line and let it into `curateHints` and `tailHint` as if the user had said it. `Use fhcxt`
  // stays recognised for old surfaces.
  assert.equal(
    isMeterItem({ seq: 1, role: 'user', text: 'use fhcxt to compress now | over budget: 120,000; aim: 500' }),
    true
  )
  assert.equal(isMeterItem({ seq: 2, role: 'user', text: 'use fhcxt to compress now' }), true)
  assert.equal(isMeterItem({ seq: 3, role: 'user', text: 'Use fhcxt | over budget: 120,000; aim: 500' }), true)
  assert.equal(isMeterItem({ seq: 4, role: 'user', text: 'use fhcxt to compress nowish, not the tool' }), false)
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
    knownSeqs: known,
    workspace: repoRoot
  })
  assert.equal(plan.reject, undefined)
  assert.equal(plan.ranges.length, 1)
  assert.deepEqual(plan.ranges[0].seqs, [2, 3])
})

test('rewriting or emptying a user message is refused (R1)', () => {
  const items = surface.map(item => ({ ...item }))
  items[0] = { seq: 1, text: '' }
  const plan = planEdits({
    view: surface,
    document: { items },
    knownSeqs: known,
    workspace: repoRoot
  })
  assert.match(plan.reject, /item 1 is a user message/)
  const changed = planEdits({
    view: surface,
    document: { items: [{ seq: 1, text: 'changed the order' }] },
    knownSeqs: known,
    workspace: repoRoot
  })
  assert.match(changed.reject, /kept verbatim and in order/)
})

test('a replaces span covering a user message is refused, and omitted user messages are kept', () => {
  const spanning = planEdits({
    view: surface,
    document: { items: [{ replaces: [1, 2], text: 'next: x' }] },
    knownSeqs: known,
    workspace: repoRoot
  })
  assert.match(spanning.reject, /covers user message item 1/)
  assert.match(spanning.reject, /Split the span around it/)

  const dropped = planEdits({
    view: surface,
    document: { items: [{ seq: 2 }, { seq: 3 }, { seq: 5 }] },
    knownSeqs: known,
    workspace: repoRoot
  })
  assert.equal(dropped.reject, undefined)
  assert.ok(dropped.notes.some(note => note.includes('item 1 is a user message')))
  assert.ok(dropped.notes.some(note => note.includes('item 4 is a user message')))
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
    knownSeqs: new Set([1, 2]),
    workspace: repoRoot
  })
  assert.equal(summary.reject, undefined)
  const real = planEdits({
    view: summaryView,
    document: { items: [{ seq: 1 }, { replaces: [2, 2], text: 'next: y' }] },
    knownSeqs: new Set([1, 2]),
    workspace: repoRoot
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
  const ranges = blockRanges(surface)
  const crossing = parseCurationPlan(
    JSON.stringify({ folds: [{ from: 1, to: 2, summary: 'next: x' }] }),
    surface,
    ranges
  )
  assert.match(crossing.reject, /covers user message item 1/)
  assert.match(crossing.reject, /Split the fold around that block/)
  const valid = parseCurationPlan(JSON.stringify({ folds: [{ from: 2, to: 2, summary: 'next: x' }] }), surface, ranges)
  assert.equal(valid.reject, undefined)
  assert.equal(valid.folds.length, 1)
  const prompt = curationPrompt(surface, {}, ranges)
  assert.match(prompt, /every user message stays verbatim and in order/)
  assert.match(prompt, /never include a user block in a fold range/)
})

test('the tool apply refuses a fold that covers a user block', async () => {
  const tool = createFhcxtTool({
    stateFor: () => ({ status: '' }),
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
    knownSeqs: known,
    workspace: repoRoot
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
    knownSeqs: known,
    workspace: repoRoot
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
    knownSeqs: known,
    workspace: repoRoot
  })
  assert.equal(kept.reject, undefined)
  assert.equal(
    kept.edits.some(edit => edit.seq === 6),
    false
  )
  const verbatim = planEdits({
    view: view,
    document: { items: [{ seq: 1 }, { seq: 6, text: 'the new turn' }] },
    knownSeqs: known,
    workspace: repoRoot
  })
  assert.equal(verbatim.reject, undefined)
})

test('rewriting or spanning an item added after the mirror was written is still refused', () => {
  const view = [...surface, { seq: 6, role: 'user', text: 'the new turn' }]
  const rewrite = planEdits({
    view: view,
    document: { items: [{ seq: 6, text: 'edited' }] },
    knownSeqs: known,
    workspace: repoRoot
  })
  assert.match(rewrite.reject, /Item 6 was added after the mirror you read was written/)
  assert.match(rewrite.reject, /fhcxt survey/)

  const span = planEdits({
    view: view,
    document: { items: [{ replaces: [5, 6], text: 'next: x' }] },
    knownSeqs: known,
    workspace: repoRoot
  })
  assert.match(span.reject, /"replaces" \[5, 6\]: item 6 was added after the mirror you read was written/)
  assert.match(span.reject, /fhcxt survey/)
})

test('a backwards replaces span is refused', () => {
  const plan = planEdits({
    view: surface,
    document: { items: [{ replaces: [3, 2], text: 'x' }] },
    knownSeqs: known,
    workspace: repoRoot
  })
  assert.match(plan.reject, /is backwards/)
})

test('a span that separates a tool call from its result is refused', () => {
  const plan = planEdits({
    view: surface,
    document: { items: [{ replaces: [2, 2], text: 'x' }, { seq: 1 }, { seq: 3 }, { seq: 4 }, { seq: 5 }] },
    knownSeqs: known,
    workspace: repoRoot
  })
  assert.match(plan.reject, /tool call "c1"/)
})

test('a dropped tool result is shortened to [pruned], a dropped call-carrying reply is kept', () => {
  const plan = planEdits({
    view: surface,
    document: { items: [{ seq: 1 }, { seq: 4 }, { seq: 5 }] },
    knownSeqs: known,
    workspace: repoRoot
  })
  assert.equal(plan.reject, undefined)
  assert.ok(plan.edits.some(edit => edit.seq === 3 && edit.text === '[pruned]'))
  assert.ok(plan.notes.some(note => note.includes('item 2 carries tool calls')))
})

test('validateSummary requires only a Next line and checks body paths', () => {
  assert.deepEqual(validateSummary('progress: x', 'body', repoRoot), ['no `Next:` line (R3): future work'])
  assert.deepEqual(validateSummary('Next: y', 'body', repoRoot), [])
  assert.deepEqual(validateSummary('next: y', 'body', repoRoot), [])
  assert.match(
    validateSummary('Next: y\nsee nowhere-else.js', 'body', repoRoot)[0],
    /neither in the folded text nor on disk/
  )
  // A path that is on disk and absent from the span is not invented, so it is not reported.
  assert.deepEqual(validateSummary('Next: y\nsee CHANGELOG.md', 'body', repoRoot), [])
})

test('approxTokens keeps ASCII at ~4 chars per token and CJK at ~1', () => {
  assert.equal(approxTokens('abcd'.repeat(250)), 250)
  assert.equal(approxTokens('中'.repeat(100)), 100)
  assert.equal(approxTokens(''), 0)
})

test('the tool refuses bad folds as text instead of throwing', async () => {
  const items = surface
  const state = { status: '' }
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

test('a meter block is refused as an endpoint, and refusals name the table size', async () => {
  // A meter line is re-injected every step, so folding one looks applied while the tokens stay put.
  // The refusal also has to carry the table's size: the retry cannot spend a survey round trip on
  // learning it, because that survey is itself two new blocks.
  const withMeter = [
    { seq: 1, role: 'user', text: 'go' },
    { seq: 2, role: 'user', text: 'CURATE NOW over budget: x' },
    { seq: 3, role: 'assistant', text: 'done' }
  ]
  const state = { status: '' }
  const tool = createFhcxtTool({
    stateFor: () => state,
    adopt: async () => ({ ok: true }),
    options: { maxItemChars: 0 }
  })
  const exec = { agent: { session: sessionOf(withMeter) } }

  const onMeter = await tool.execute({ action: 'apply', folds: [[2, 2, 'next: x']] }, exec)
  assert.equal(onMeter.ok, false)
  assert.match(onMeter.rendered, /#2 is a meter line/)
  assert.match(onMeter.rendered, /3 blocks, 1 of them meter lines/)

  const outside = await tool.execute({ action: 'apply', folds: [[1, 99, 'next: x']] }, exec)
  assert.match(outside.rendered, /3 blocks, 1 of them meter lines/)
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
    knownSeqs: knownExecuting,
    workspace: repoRoot
  })
  assert.equal(kept.reject, undefined)
  assert.equal(kept.ranges.length, 1)

  const covering = planEdits({
    view: executing,
    document: { items: [{ seq: 1 }, { replaces: [2, 3], text: 'next: x' }] },
    knownSeqs: knownExecuting,
    workspace: repoRoot
  })
  assert.match(covering.reject, /tool call "now"/)
})

test('overlapping folds are refused instead of silently dropping the later run', async () => {
  // `foldsToItems` keys runs by their first surface index, so the second of two overlapping runs was
  // never emitted while the reply still said `applied:`.
  const state = { status: '' }
  const tool = createFhcxtTool({
    stateFor: () => state,
    adopt: async () => ({ ok: true }),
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
  assert.equal(overlap.ok, false)
  assert.match(overlap.rendered, /#1-#3 and #2-#4 overlap/)
})

test('an executing call is allowed even when a meter line follows it', () => {
  // The newest assistant item is not always the last item: a meter line can be appended after the call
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
    knownSeqs: new Set([1, 2, 3, 4]),
    workspace: repoRoot
  })
  assert.equal(plan.reject, undefined)
  assert.equal(plan.ranges.length, 1)
})

test('tailHint names the foldable span without a cache figure', () => {
  // The hint is the span only: a token figure beside it was one more number to reconcile with the
  // survey, and the model acts on the span. A meter line is still not an endpoint.
  const withMeter = [
    { seq: 1, role: 'assistant', text: 'a'.repeat(400), toolCalls: [call('c1')] },
    { seq: 2, role: 'tool', callId: 'c1', text: 'b'.repeat(400) },
    { seq: 3, role: 'user', text: `CURATE NOW x ${'c'.repeat(400)}` }
  ]
  assert.equal(tailHint(withMeter), 'hint:#1-#1')
})

test('survey names the block count beside the item count', () => {
  // `items=` counts surface items with meter lines removed while block numbers include them, so the
  // two numbers differ; a model reading `items=` as the block count folds one block too far.
  const lines = renderSurvey({ session: sessionOf(surface), state: freshState(), options: { maxItemChars: 0 } }).split(
    '\n'
  )
  assert.match(lines[0], /^items=5 blocks=4 tok=/)
})

test('survey marks real user messages, plugin notes, meter and empty blocks in the table', () => {
  // A fold note is user-role but editable history: `isUserUtterance` excludes it for R1, so the table
  // has to mark it apart from a real message or the model reads its own note as untouchable evidence.
  // One mark per block line replaces the `user:`/`note:` listings, which re-printed seqs and sizes.
  const view = [
    { seq: 1, role: 'user', text: 'task' },
    { seq: 2, role: 'user', text: 'Next: x\nconclusion', sourceKind: 'freehand-prune' },
    { seq: 3, role: 'assistant', text: '' },
    { seq: 4, role: 'user', text: 'Use fhcxt | over budget: 1' }
  ]
  const text = renderSurvey({ session: sessionOf(view), state: freshState(), options: { maxItemChars: 0 } })
  assert.match(text, /^#1 1 \S+ user task$/m)
  assert.match(text, /^#2 2 \S+ note Next: x/m)
  assert.match(text, /^#3 3 0 empty$/m)
  assert.match(text, /^#4 4 \S+ meter Use fhcxt/m)
  assert.match(text, /not foldable/)
  assert.doesNotMatch(text, /, drop\)/)
})

test('the folds schema carries the one-apply batching rule, not the description or the notice', async () => {
  // The notice line is short and the tool's own schema carries the arguments. Batching lives in the
  // folds parameter description, where a caller already reads the shape, not in the per-step notice.
  const tool = createFhcxtTool({ stateFor: () => freshState(), adopt: async () => ({ ok: true }), options: {} })
  assert.doesNotMatch(tool.description, /send every fold in one apply call/i)
  assert.match(tool.parameters.properties.folds.description, /include every fold in one apply call/)
  assert.match(tool.parameters.properties.folds.description, /no user message/)
  assert.equal(tool.parameters.properties.folds.items.type, 'array')
  assert.equal(tool.parameters.properties.folds.items.maxItems, 3)
  const state = freshState({ tokens: 120000, view: surface })
  const options = { curateAtContext: 1000, curateSinceEdit: 0, curateRepeatSteps: 0, curateAimRatio: 0.125 }
  const notice = meterText({ state, options })
  assert.doesNotMatch(notice, /send every fold in one apply call/)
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
  assert.deepEqual(state.foldedTable, { blocks: 5, spans: [[2, 4]] })

  const second = await tool.execute({ action: 'apply', folds: [[2, 4, 'next: y']] }, exec)
  assert.equal(second.ok, false)
  assert.match(second.rendered, /#2-#4 moved up by 2/)

  await tool.execute({ action: 'survey' }, exec)
  assert.equal(state.foldedTable, null)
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
  assert.match(second.rendered, /the previous apply renumbered this table/)
  assert.match(second.rendered, /4 blocks/)
  assert.doesNotMatch(second.rendered, /send every fold in one apply call/)
  assert.match(second.rendered, /run fhcxt survey before retrying/)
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

test('the reminder names the tool and the span it asks for', () => {
  const state = () =>
    freshState({
      tokens: 120000,
      view: [
        { seq: 1, role: 'user', text: 'hello' },
        { seq: 2, role: 'tool', callId: 'c1', text: 'x'.repeat(4000) }
      ]
    })
  const options = { curateAtContext: 1000, curateSinceEdit: 0, curateRepeatSteps: 0, curateAimRatio: 0.125 }
  const first = meterText({ state: state(), options })
  // A user turn that names the tool: the arguments live in the tool's own schema, so the notice does
  // not repeat them, and it carries no path the tool can find by itself.
  assert.equal(first, 'use fhcxt to compress now | over budget: 120,000; aim: 500 | hint:#2-#2')
  assert.doesNotMatch(first, /session_log|CURATE|reminder|file:|re-sent/)
  // No once-per-session explanation either: the tool's description carries the contract.
  const same = state()
  same.meter.tokens += 40000
  const again = meterText({ state: same, options })
  assert.match(again, /^use fhcxt to compress now \|/)
})

test('a recorded measurement is a number, and the notice fires from it', () => {
  // `record` stores the number, not the measurement object. Reading `.contextTokens` off it produced
  // `NaN`, which silenced every trigger and left the notice out of every step after the split.
  const state = freshState({ view: [{ seq: 1, role: 'user', text: 'hello' }] })
  record(state, { contextTokens: 120000 })
  assert.equal(state.meter.tokens, 120000)
  const options = { curateAtContext: 1000, curateSinceEdit: 0, curateRepeatSteps: 0, curateAimRatio: 0.125 }
  assert.match(meterText({ state, options }), /^use fhcxt to compress now \| over budget: 120,000/)
  // A heuristic measurement is not a reason to nag: it is marked and stays silent.
  record(state, { contextTokens: 120000, estimated: true })
  assert.equal(meterText({ state, options }), null)
})

test('a refusal the model has already read is announced once, not every step', () => {
  // A model that keeps resending the same bad edit re-runs `adopt` every step; a status line that
  // never changes is read as housekeeping and costs a notice per step, so the second identical
  // refusal stays silent. A different refusal, or any status after a real edit, shows again.
  const state = () => freshState({ tokens: 100, view: [{ seq: 1, role: 'user', text: 'hello' }] })
  const options = { curateAtContext: 100000, curateSinceEdit: 0, curateRepeatSteps: 0, curateAimRatio: 0.125 }
  const first = state()
  first.status.set('context edit not applied: Item 8 was added after the mirror you read was written; run fhcxt survey')
  assert.match(meterText({ state: first, options }), /^fhcxt status: context edit not applied/)
  assert.equal(meterText({ state: first, options }), null)
  first.status.set('context edit not applied: item 9 is not in your context')
  assert.match(meterText({ state: first, options }), /item 9 is not in your context/)
  // A success is never suppressed: the same fold can land twice in one session.
  first.status.set('context edit applied: 1 change')
  assert.match(meterText({ state: first, options }), /context edit applied/)
  assert.match(meterText({ state: first, options }), /context edit applied/)
})

test('`recall` lists folds from the session log and returns their originals', async () => {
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

  const list = await tool.execute({ action: 'recall' }, exec)
  assert.equal(list.ok, true)
  assert.match(list.rendered, /fold 5: seqs 2-4 \(3 items, [\d.]+k? tok\)/)
  assert.match(list.rendered, /\{fold\}.*\{seq\}/)

  const whole = await tool.execute({ action: 'recall', fold: 5 }, exec)
  assert.equal(whole.ok, true)
  assert.match(whole.rendered, /## seq 2 \[assistant\]/)
  assert.match(whole.rendered, /## seq 3 \[tool\]/)
  assert.match(whole.rendered, /## seq 4 \[assistant\]/)
  assert.match(whole.rendered, /- call c1 rg \{\}/)
  assert.match(whole.rendered, /EXACT BYTES: 0xdeadbeef/)

  const one = await tool.execute({ action: 'recall', seq: 3 }, exec)
  assert.equal(one.ok, true)
  assert.match(one.rendered, /## seq 3 \[tool\]/)
  assert.match(one.rendered, /EXACT BYTES: 0xdeadbeef/)

  const notFolded = await tool.execute({ action: 'recall', seq: 1 }, exec)
  assert.equal(notFolded.ok, false)
  assert.match(notFolded.rendered, /seq 1 is not in any folded span/)
  assert.match(notFolded.rendered, /fold 5: seqs 2-4/)

  const noFold = await tool.execute({ action: 'recall', fold: 99 }, exec)
  assert.equal(noFold.ok, false)
  assert.match(noFold.rendered, /no fold with event seq 99/)

  const both = await tool.execute({ action: 'recall', fold: 5, seq: 3 }, exec)
  assert.equal(both.ok, false)
  assert.match(both.rendered, /not both/)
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
  const clipped = await tool.execute({ action: 'recall', fold: 3 }, exec)
  assert.match(clipped.rendered, /\[recall truncated: \d+ more characters/)
  assert.match(clipped.rendered, /\{fold\} for a whole fold/)
  const uncapped = await tool.execute({ action: 'recall', fold: 3, maxChars: 0 }, exec)
  assert.doesNotMatch(uncapped.rendered, /recall truncated/)
  assert.match(uncapped.rendered, /x{500}/)
  const bad = await tool.execute({ action: 'recall', fold: 3, maxChars: -1 }, exec)
  assert.equal(bad.ok, false)
  assert.match(bad.rendered, /maxChars must be a non-negative integer/)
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
  await tool.execute({ action: 'recall' }, exec)
  await tool.execute({ action: 'recall' }, exec)
  assert.equal(reads, 1)
  events.push({
    seq: 2,
    surfaceOp: { op: 'replace', startSeq: 1, endSeq: 1 },
    sourceEventSeqs: [1],
    ...eventOf({ seq: 2, role: 'user', text: 'note' })
  })
  session.seq = 3
  const list = await tool.execute({ action: 'recall' }, exec)
  assert.equal(reads, 2)
  assert.match(list.rendered, /fold 2: seqs 1 \(1 item, /)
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
  assert.equal(state.meter.baselineStale, true)
  assert.equal(state.meter.baselineTokens, null)
  assert.equal(state.surface.lastStepInput, 0)

  // The mirror is the post-edit surface: the span became one item, the rest kept their seqs.
  const written = JSON.parse(readFileSync(state.path, 'utf8'))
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
  // derived from the aim only buys one more meter line; a user message is never foldable, so it splits
  // the hint instead of being named as part of a range.
  const view = [
    { seq: 1, role: 'user', text: 'a'.repeat(4000) },
    { seq: 2, role: 'assistant', text: '', toolCalls: [call('c1')] },
    { seq: 3, role: 'tool', callId: 'c1', text: 'b'.repeat(4000) },
    { seq: 4, role: 'user', text: 'c'.repeat(4000) },
    { seq: 5, role: 'assistant', text: 'done' }
  ]
  assert.equal(tailHint(view), 'hint:#2-#2,#4-#4')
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

test('survey prints the immovable split when the harness reported one', () => {
  const state = freshState({ breakdown: { systemTokens: 1234, toolsTokens: 567 } })
  const text = renderSurvey({ session: sessionOf(surface), state })
  assert.match(text, /^fixed=system 1\.2k \+ tools 567$/m)
})

test('survey prices its table and role split from the measured nodes', () => {
  const state = freshState({
    nodes: new Map([
      [3, 4321],
      [5, 1234]
    ])
  })
  const text = renderSurvey({ session: sessionOf(surface), state })
  // Items 3 and 5 are the measured ones: the block table and the role split must use the node price;
  // before this, only the meter line was priced and survey reported estimates.
  assert.match(text, /^#2 2-3 4\.3k/m)
  assert.match(text, /^#4 5 1\.2k/m)
  assert.match(text, /tool=1\/4\.3k/)
  const total = withPrices(surface, state.meter).reduce(
    (sum, item) => sum + (Number.isFinite(item.tokens) ? item.tokens : itemTokens(item)),
    0
  )
  const shown = total < 1000 ? String(Math.round(total)) : `${(total / 1000).toFixed(1)}k`
  assert.match(text, new RegExp(`tok=${shown.replace('.', '\\.')}`))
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
