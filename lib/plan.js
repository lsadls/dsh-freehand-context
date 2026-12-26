/**
 * The plan: an edited document or a set of fold ranges, resolved into surface operations.
 *
 * `planEdits` is the one validator every edit crosses — the model's file, the `fhcxt` tool's folds,
 * and the delegated plan — so the rules live here once: ids resolve against the current surface in
 * surface order, a tool call never separates from its result, and a user message is never emptied.
 * `commitPlan` turns the accepted plan into durable replacements and appends.
 *
 * @module lib/plan
 */
import { randomUUID } from 'node:crypto'
import { spanProblem } from './blocks.js'
import { instructionAuthority, isSurveyItem, isUserUtterance, retiredSnapshots } from './surface.js'

/** Text left where a tool result was dropped: empty, so no marker pollutes the context. */
const PRUNE_PLACEHOLDER = ''

/**
 * Wrap a fold summary in `<summary>…</summary>`: a summary is a user-role item, so without the tag
 * it sits in the transcript indistinguishable from the user's own words, and a folded run of
 * answered work read as a fresh request. Only a fold's summary text is tagged — an in-place
 * rewrite, an added item and a retired line commit plain. Text that already carries the tag is
 * left alone, since a summary copied back through `recall` or a file edit arrives wrapped.
 * @param text - the fold summary text about to be committed.
 * @returns The tagged text.
 */
export function asSummary(text) {
  const trimmed = text.trim()
  if (trimmed.startsWith('<summary>') && trimmed.endsWith('</summary>')) return trimmed
  return `<summary>${trimmed}</summary>`
}

/** Whether two texts are the same edit (line endings and trailing spaces do not count). */
function sameText(left, right) {
  const normalize = value =>
    value
      .replace(/\r\n/g, '\n')
      .replace(/[ \t]+$/gm, '')
      .replace(/\s+$/, '')
  return normalize(left) === normalize(right)
}

/** Fold dropped seqs into runs of consecutive surface positions. */
function runsOf(seqs, positionOf) {
  const sorted = [...seqs].sort((left, right) => positionOf(left) - positionOf(right))
  const runs = []
  for (const seq of sorted) {
    const last = runs[runs.length - 1]
    if (last !== undefined && positionOf(last[last.length - 1]) + 1 === positionOf(seq)) last.push(seq)
    else runs.push([seq])
  }
  return runs
}

/**
 * Check that the planned surface still pairs every tool call with its result.
 * A provider rejects a request whose assistant tool call has no result, or whose result has no call,
 * so an edit that separates them is refused instead of sent.
 * @param view - the current surface items.
 * @param plan - the plan about to be committed.
 * @returns the reason to refuse the edit, or undefined when the pairing holds.
 */
function pairingProblem(view, plan) {
  const replaced = new Set(plan.ranges.flatMap(range => range.seqs))
  const callSeqs = new Map()
  const resultSeqs = new Map()
  for (const item of view) {
    if (replaced.has(item.seq)) continue
    if (item.role === 'assistant') {
      for (const call of item.toolCalls ?? []) callSeqs.set(call.id, item.seq)
    } else if (item.role === 'tool' && item.callId !== null && item.callId !== undefined) {
      resultSeqs.set(item.callId, item.seq)
    }
  }
  // The newest *assistant* item, not the literal last item: a survey line or an empty assistant message can be
  // appended after the call the current turn is executing.
  let lastAssistantSeq
  for (const item of view) if (item.role === 'assistant') lastAssistantSeq = item.seq
  for (const [id, seq] of callSeqs) {
    if (resultSeqs.has(id)) continue
    // The newest assistant item can be the call the current turn is executing: its result is appended
    // only after the tool returns, so the pair is legitimately incomplete while the plan is validated.
    // Requiring it here refused every fold made from inside a tool call — the fold that answers a
    // A survey is always answered by such a call, so the tool could not compress the step it was asked to.
    // A span that *covers* such a call is still refused, by `rangePairingProblem`: folding it would
    // leave the result appended to a surface that no longer has its call.
    if (lastAssistantSeq !== undefined && seq === lastAssistantSeq) continue
    return `item ${seq} calls the tool "${id}" whose result you removed; remove the call and its result together, in one "replaces" span`
  }
  for (const [id, seq] of resultSeqs) {
    if (!callSeqs.has(id)) {
      return `item ${seq} answers the tool call "${id}" that you removed; remove the call and its result together, in one "replaces" span`
    }
  }
  return undefined
}

export function planEdits({ view, document, knownSeqs }) {
  if (document === null || typeof document !== 'object' || Array.isArray(document)) {
    return { reject: 'the file must be a JSON object with an "items" array' }
  }
  if (!Array.isArray(document.items)) return { reject: '"items" must be an array' }

  const position = new Map(view.map((item, index) => [item.seq, index]))
  // The instruction snapshot in force is untouchable; every earlier snapshot is retired without being
  // asked (see `retiredSnapshots`).
  const authority = instructionAuthority(view)
  const isAuthority = item => authority !== undefined && item.seq === authority
  // The host re-sends a snapshot whole rather than a diff, so a later copy of a kind supersedes every
  // earlier one: the old copies are dead weight the model never needs again. Retiring them is
  // housekeeping, not a judgement — it happens whether or not the model kept the block, which is why
  // it is not a prompt rule — and it is withheld per kind until the last copy has been read.
  const retired = retiredSnapshots(view, knownSeqs)
  // Survey lines are the plugin's own, re-injected every step, so an old one is dead weight no matter
  // what the model wrote: it is dropped here instead of being asked for in the hint or accepted as an
  // edit. Only a survey the model has already read is touched, the same rule the snapshots follow.
  for (const item of view) {
    if (isSurveyItem(item) && knownSeqs.has(item.seq)) retired.set(item.seq, '')
  }
  const stale = new Set(retired.keys())
  const kept = new Set()
  const claimed = new Set()
  const edits = []
  const ranges = []
  const adds = []

  const resolveKnown = seq => {
    if (!position.has(seq)) return `item ${seq} is not in your context`
    if (!knownSeqs.has(seq)) {
      return `item ${seq} was added after the mirror you read was written; run fhcxt survey and edit by the ids it lists`
    }
    return undefined
  }

  for (const entry of document.items) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      return { reject: 'every item must be a JSON object' }
    }
    const text = typeof entry.text === 'string' ? entry.text : ''
    if (entry.replaces !== undefined) {
      const span = entry.replaces
      if (!Array.isArray(span) || span.length !== 2 || !span.every(Number.isInteger)) {
        return { reject: '"replaces" must be [startSeq, endSeq]' }
      }
      const [startSeq, endSeq] = span
      const unknown = resolveKnown(startSeq) ?? resolveKnown(endSeq)
      if (unknown !== undefined) return { reject: `"replaces" [${startSeq}, ${endSeq}]: ${unknown}` }
      const startIndex = position.get(startSeq)
      const endIndex = position.get(endSeq)
      if (startIndex > endIndex) {
        return {
          reject: `"replaces" [${startSeq}, ${endSeq}] is backwards: startSeq comes after endSeq in your context`
        }
      }
      const items = view.slice(startIndex, endIndex + 1)
      // The same legality judgement every entry point uses (`lib/blocks.js`); only the wording is this
      // entry point's own, because a file edit speaks in seqs.
      const label = `"replaces" [${startSeq}, ${endSeq}]`
      const problem = spanProblem(items, authority)
      if (problem !== undefined) {
        if (problem.kind === 'authority') {
          return {
            reject: `${label} covers item ${problem.seq}, the workspace instructions in force; a later snapshot supersedes it, so it stays until one arrives. Fold around it`
          }
        }
        if (problem.kind === 'user') {
          return {
            reject: `${label} covers user message item ${problem.seq}; user messages are kept verbatim and in order. Split the span around it and fold only the remaining blocks`
          }
        }
        return { reject: `${label}: ${problem.detail}` }
      }
      for (const item of items) {
        if (claimed.has(item.seq)) return { reject: `item ${item.seq} is claimed by two entries` }
        claimed.add(item.seq)
      }
      ranges.push({
        items,
        seqs: items.map(item => item.seq),
        startSeq,
        endSeq,
        text,
        pos: startIndex
      })
      continue
    }
    if (entry.seq !== undefined) {
      const index = position.get(entry.seq)
      if (index === undefined) return { reject: `Item ${entry.seq} is not in your context` }
      const base = view[index]
      if (kept.has(base.seq) || claimed.has(base.seq)) return { reject: `item ${base.seq} appears twice` }
      kept.add(base.seq)
      // Keeping an item is a no-op, and an id added after the mirror was written cannot be dropped
      // anyway (`dropped` only filters known ids), so carrying one in the kept list is let through
      // instead of refusing the whole edit: the model has to re-list the surface to keep the rest,
      // and the only ids it was told to re-read never appear in the file it was told to re-read.
      // Rewriting the text of such an item still is a refusal — the model never read that item.
      if (entry.text === undefined) continue
      if (sameText(text, base.text ?? '')) continue
      if (!knownSeqs.has(entry.seq)) {
        return {
          reject: `Item ${entry.seq} was added after the mirror you read was written; run fhcxt survey and edit by the ids it lists`
        }
      }
      // Rewriting an assistant reply in place would edit the record of what was said; a `replaces`
      // span is the way to cover it, so this entry is skipped instead of refusing the whole file.
      if (base.role === 'assistant') continue
      if (isAuthority(base)) {
        return {
          reject: `item ${base.seq} is the workspace instructions in force; it is kept as sent and superseded by a later snapshot, so it cannot be rewritten. Leave it as {seq} or fold the blocks around it`
        }
      }
      // A snapshot being retired is not rewritten: its range replaces it whole, so an in-place edit
      // would write the same seq twice and the model's text would be overwritten anyway.
      if (stale.has(base.seq)) continue
      // A real user message is never rewritten in place: even a shortened version edits the user's own
      // words, and an empty one erases an instruction while keeping its slot.
      if (isUserUtterance(base)) {
        return {
          reject: `item ${base.seq} is a user message; it is kept verbatim and in order, so it cannot be rewritten in place. Leave it as {seq} or fold the blocks around it`
        }
      }
      edits.push({
        seq: base.seq,
        text: text.trim().length > 0 ? text : PRUNE_PLACEHOLDER,
        pos: index
      })
      continue
    }
    if (entry.role !== undefined && entry.role !== 'user') {
      return { reject: 'an item you add must have role "user"' }
    }
    if (text.trim().length > 0) {
      adds.push({ text, pos: view.length + adds.length })
    }
  }

  // Everything the model saw and did not keep or claim was dropped by it. A tool result must stay,
  // because its call is still in the transcript; an assistant message carrying tool calls must also
  // stay, because its results are still there. Items appended after the model read the file are not
  // the model's to delete here, so they are left alone.
  const dropped = view.filter(
    item => knownSeqs.has(item.seq) && !kept.has(item.seq) && !claimed.has(item.seq) && !stale.has(item.seq)
  )
  for (const item of dropped) {
    if (isUserUtterance(item)) {
      claimed.add(item.seq)
    } else if (item.role === 'tool') {
      claimed.add(item.seq)
      edits.push({ seq: item.seq, text: PRUNE_PLACEHOLDER, pos: position.get(item.seq) })
    } else if (item.role === 'assistant' && item.toolCalls !== undefined) {
      claimed.add(item.seq)
    }
  }
  const foldable = dropped.filter(item => !claimed.has(item.seq)).map(item => item.seq)
  for (const run of runsOf(foldable, seq => position.get(seq))) {
    const items = run.map(seq => view[position.get(seq)])
    ranges.push({
      items,
      seqs: run,
      startSeq: run[0],
      endSeq: run[run.length - 1],
      text: '',
      folded: run.length,
      pos: position.get(run[0])
    })
  }

  for (const run of runsOf(
    [...stale].filter(seq => !claimed.has(seq)),
    seq => position.get(seq)
  )) {
    // A run is split where the line it leaves behind differs: a retired skill invocation keeps its
    // name, so it cannot share a range with a snapshot that leaves nothing; a survey line is marked
    // apart so its retirement says what it retired.
    let group = []
    const flush = () => {
      if (group.length === 0) return
      const items = group.map(seq => view[position.get(seq)])
      ranges.push({
        items,
        seqs: group,
        startSeq: group[0],
        endSeq: group[group.length - 1],
        text: retired.get(group[0]),
        folded: group.length,
        auto: isSurveyItem(items[0]) ? 'survey' : true,
        pos: position.get(group[0])
      })
      group = []
    }
    for (const seq of run) {
      if (
        group.length > 0 &&
        (retired.get(group[0]) !== retired.get(seq) ||
          isSurveyItem(view[position.get(group[0])]) !== isSurveyItem(view[position.get(seq)]))
      ) {
        flush()
      }
      group.push(seq)
    }
    flush()
  }
  const plan = { edits, ranges, adds }
  const problem = pairingProblem(view, plan)
  if (problem !== undefined) return { reject: problem }
  return plan
}

/**
 * Build token-meter's `compaction/prune` shadow-price batch entry for a surface `replace`.
 * Without an adjacent `compaction/prune` claim, token-meter folds multi-node (and
 * non-system single-node) replacements at zero delta, leaving the UI's context
 * meter stale until the next provider usage report. Log-only event; never on the
 * surface. Returns null when the shadowed nodes are not an exact current surface
 * span (the format validator rejects anything else).
 */
function shadowPriceInput(session, tokenMeter, startSeq, endSeq, seqs) {
  if (!Array.isArray(seqs) || seqs.length === 0) return null
  if (typeof tokenMeter?.estimateMessage !== 'function' || typeof session.deriveEventMessage !== 'function') return null
  let shadowedTokenCount = 0
  for (const seq of seqs) {
    const event = session.eventAt(Number(seq))
    const message = event === undefined ? null : session.deriveEventMessage(event)
    if (message != null) shadowedTokenCount += tokenMeter.estimateMessage(message)
  }
  return [
    'compaction/prune',
    {
      shadowedRange: { start: Number(startSeq), end: Number(endSeq) },
      shadowedSeqs: seqs.map(Number),
      shadowedTokenCount
    }
  ]
}

/** Append a `replace` together with its shadow price in one atomic host batch. */
function commitReplace(session, shadowPrice, type, data, options) {
  if (shadowPrice !== null) {
    // Host batch append validates every member's surface rules before pushing
    // anything to the log: a refused replacement never leaves an orphan prune.
    session.append([shadowPrice, [type, data, options]])
  } else {
    session.append(type, data, options)
  }
}

/**
 * Commit a plan as durable surface replacements and appends, in surface order.
 * @param session - session receiving the replacements.
 * @param plan - the plan to apply.
 * @param tokenMeter - host token meter used to shadow-price replacements (null skips metering).
 * @returns the number of committed operations.
 */
export function commitPlan(session, plan, tokenMeter = null) {
  const operations = [
    ...plan.edits.map(edit => ({ kind: 'edit', ...edit })),
    ...plan.ranges.map(range => ({ kind: 'range', ...range }))
  ].sort((left, right) => left.pos - right.pos)
  let committed = 0
  for (const operation of operations) {
    if (operation.kind === 'edit') {
      const event = session.eventAt(operation.seq)
      if (event === undefined) continue
      const onSurface = [...(session.surface?.nodes ?? [])].some(seq => Number(seq) === Number(operation.seq))
      const prune = onSurface
        ? shadowPriceInput(session, tokenMeter, operation.seq, operation.seq, [operation.seq])
        : null
      const options = {
        surfaceOp: { op: 'replace', startSeq: operation.seq, endSeq: operation.seq },
        sourceEventSeqs: [operation.seq]
      }
      if (event.type === 'tool/result') {
        commitReplace(
          session,
          prune,
          'tool/result',
          {
            ...event.data,
            message: { ...event.data.message, content: [{ type: 'text', text: operation.text }] }
          },
          options
        )
      } else {
        commitReplace(
          session,
          prune,
          'user/message',
          {
            id: randomUUID(),
            role: 'user',
            content: [{ type: 'text', text: operation.text }],
            source: { kind: 'freehand-edit', form: 'survey', summary: 'rewritten by the model' }
          },
          options
        )
      }
      committed += 1
      continue
    }
    if (operation.kind === 'range') {
      // `operation.seqs` comes from the mirror, which hides system/developer nodes (see
      // `buildItems`). The host validates `sourceEventSeqs` against the real surface slice, so
      // rebuild the list here or a span crossing a system prompt is refused as `missing N`.
      // `surface.nodes` holds seqs as strings; compare numerically or `indexOf` never matches and
      // the span silently falls back to the mirror list (which lacks system/developer nodes).
      const nodes = [...session.surface.nodes]
      const from = nodes.findIndex(seq => Number(seq) === Number(operation.startSeq))
      const to = nodes.findIndex(seq => Number(seq) === Number(operation.endSeq))
      // `sourceEventSeqs` must be numbers: the host rejects strings with "must densely contain
      // non-negative safe integers", and `surface.nodes` holds seqs as strings.
      const exactSpan = from >= 0 && to >= from ? nodes.slice(from, to + 1).map(Number) : null
      const spanned = exactSpan ?? operation.seqs
      const count = spanned.length
      const surveyRetire = operation.auto === 'survey'
      const autoRetire = operation.auto !== undefined && operation.auto !== false
      // A fold range carries the model's summary; a retirement or a prune leaves nothing behind —
      // its old `[survey retired: N messages]` / `[superseded snapshot retired: N messages]` /
      // `[context pruned: N messages]` markers only polluted the context. Only the summary is
      // tagged `<summary>`: the plugin's own housekeeping text is not a summary.
      const summary = operation.text.trim()
      const text = summary.length > 0 ? summary : ''
      // Only a fold's summary is tagged; a snapshot retirement's own line (a skill's name) is
      // housekeeping text, not a summary, and stays plain.
      const body = !autoRetire && text.length > 0 ? asSummary(text) : text
      commitReplace(
        session,
        shadowPriceInput(session, tokenMeter, operation.startSeq, operation.endSeq, exactSpan),
        'user/message',
        {
          id: randomUUID(),
          role: 'user',
          content: [{ type: 'text', text: body }],
          source: {
            // An auto-retired block is the plugin's own housekeeping, not an edit the model asked for:
            // `freehand-collapse` names that, and `freehand-prune` stays what the model folded.
            kind: autoRetire ? 'freehand-collapse' : 'freehand-prune',
            form: 'survey',
            summary: surveyRetire
              ? `a survey line retired by the plugin`
              : autoRetire
                ? `a superseded snapshot retired by the plugin`
                : operation.folded === undefined
                  ? `the model replaced ${count} messages`
                  : `the model pruned ${count} messages`
          }
        },
        {
          surfaceOp: { op: 'replace', startSeq: operation.startSeq, endSeq: operation.endSeq },
          sourceEventSeqs: spanned
        }
      )
      committed += 1
    }
  }
  for (const add of plan.adds) {
    session.append(
      'user/message',
      {
        id: randomUUID(),
        role: 'user',
        content: [{ type: 'text', text: add.text }],
        source: { kind: 'freehand-edit', form: 'survey', summary: 'added by the model' }
      },
      { surfaceOp: 'append' }
    )
    committed += 1
  }
  return committed
}
