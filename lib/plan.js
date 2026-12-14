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
import { existsSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { isUserUtterance, rangePairingProblem } from './surface.js'

/** Text left where a tool result was dropped. */
const PRUNE_PLACEHOLDER = '[pruned]'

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
  // The newest *assistant* item, not the literal last item: a meter line or an empty notice can be
  // appended after the call the current turn is executing.
  let lastAssistantSeq
  for (const item of view) if (item.role === 'assistant') lastAssistantSeq = item.seq
  for (const [id, seq] of callSeqs) {
    if (resultSeqs.has(id)) continue
    // The newest assistant item can be the call the current turn is executing: its result is appended
    // only after the tool returns, so the pair is legitimately incomplete while the plan is validated.
    // Requiring it here refused every fold made from inside a tool call — the fold that answers a
    // A reminder is always answered by such a call, so the tool could not compress the step it was asked to.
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

const COMMAND_RE = /^(?:rg|sed|cat|python3?|git|fd|bun|uv|node|curl|zsh|bash|jq|ls|wc|head|tail|diff)\b/
// Paths in a conclusion line. Checked by basename against the folded text, so `./x/y.py` and `x/y.py`
// both pass and a path the model only remembers approximately still fails.
// Only a name with a whitelisted extension counts as a path in a conclusion line. Two looser forms
// were tried and both misfire on prose: `[./]` matched decimals ("ran in 4.2s" named a path `4.2`), and
// requiring a `/` matched a slash-separated phrase ("persona/tools.restrict/").
const PATH_RE = /[\w-]+\.(?:py|js|mjs|ts|json|md|yml|yaml|go|rs|sh|txt|toml)/g

const normalizeText = text =>
  String(text ?? '')
    .replace(/`/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .join(' ')

/** Items of one `open:`/`next:` line, or null when the line is absent. */
function fieldItems(summary, name) {
  for (const line of String(summary ?? '').split('\n')) {
    const trimmed = line.trim()
    const at = trimmed.indexOf(':')
    if (at <= 0) continue
    if (trimmed.slice(0, at).trim().toLowerCase() !== name) continue
    return trimmed
      .slice(at + 1)
      .split(',')
      .map(part => part.trim())
      .filter(part => part.length > 0)
  }
  return null
}

/**
 * Check a fold summary against `docs/curation-rules.md` R3.
 *
 * Form only: whether the description is *sufficient* is not decidable, so it stays with the fold rules
 * and with `recall` when a fold turns out wrong. `next:` is exempt from the verbatim checks (it names
 * future work, so its paths need not exist yet) and numbers are not checked at all: units, rounding and
 * Chinese numerals make that check misfire, and a wrong number is recoverable through `open:`.
 *
 * The result is advisory: callers report these as notes on an applied fold, they do not reject it.
 * A mismatch is cheap to see and expensive to fix by re-sending a summary, and every check here is a
 * heuristic that misfires on prose (a bare `dsh.json` in a conclusion line, a path quoted from an
 * earlier block) — so a wrong guess must not cost a whole round.
 * @param summary - the replacement text.
 * @param origin - the folded items' text, joined.
 * @param workspace - base for the body-path existence check.
 * @returns a list of problems, reported as notes by the caller.
 */
export function validateSummary(summary, origin, workspace = process.cwd()) {
  const problems = []
  const opens = fieldItems(summary, 'open')
  const next = fieldItems(summary, 'next')
  // `open:` is optional: a fold that is pure cleanup has nothing worth pointing back at, and demanding
  // one item makes the model invent a path — the exact fabrication the pointer exists to prevent. The
  // `recall` is the fallback. When given, only a command is checked: a path is a retrieval pointer,
  // and whether it exists says nothing about the fold.
  if (next === null) problems.push('summary needs a `next:` line (R3): future work')
  const flat = normalizeText(origin)
  for (const item of opens ?? []) {
    if (COMMAND_RE.test(item) && !flat.includes(normalizeText(item)))
      problems.push(`\`open:\` command is not in the folded text: ${item}`)
  }
  // Only the first `progress:` line is a field; a second one is body text and gets the verbatim
  // check. Otherwise any prose line starting with `progress:` would silently escape the check.
  let seenProgress = false
  const body = String(summary ?? '')
    .split('\n')
    .filter(line => {
      const at = line.indexOf(':')
      const head = at > 0 ? line.slice(0, at).trim().toLowerCase() : ''
      if (head === 'open' || head === 'next') return false
      if (head === 'progress' && !seenProgress) {
        seenProgress = true
        return false
      }
      return true
    })
    .join('\n')
  for (const token of body.match(PATH_RE) ?? []) {
    const head = token.split(':')[0]
    const base = basename(head)
    if (flat.includes(normalizeText(token))) continue
    if (base && flat.includes(normalizeText(base))) continue
    // The span only holds what is being folded, so a path from an earlier block is not an invented
    // one. Existence is the check that still catches invention.
    if (existsSync(resolve(workspace, head)) || existsSync(head)) continue
    problems.push(`summary names ${token}, which is neither in the folded text nor on disk`)
  }
  return problems
}

export function planEdits({ view, document, knownSeqs, workspace }) {
  if (document === null || typeof document !== 'object' || Array.isArray(document)) {
    return { reject: 'the file must be a JSON object with an "items" array' }
  }
  if (!Array.isArray(document.items)) return { reject: '"items" must be an array' }

  const position = new Map(view.map((item, index) => [item.seq, index]))
  const kept = new Set()
  const claimed = new Set()
  const edits = []
  const ranges = []
  const adds = []
  const notes = []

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
      const userItem = items.find(isUserUtterance)
      if (userItem !== undefined) {
        return {
          reject: `"replaces" [${startSeq}, ${endSeq}] covers user message item ${userItem.seq}; user messages are kept verbatim and in order (R1). Split the span around it and fold only the remaining blocks`
        }
      }
      for (const item of items) {
        if (claimed.has(item.seq)) return { reject: `item ${item.seq} is claimed by two entries` }
        claimed.add(item.seq)
      }
      const problem = rangePairingProblem(items)
      if (problem !== undefined) return { reject: `"replaces" [${startSeq}, ${endSeq}]: ${problem}` }
      // R3 is a quality target, not a gate: refusing a fold makes the model re-send the whole summary,
      // and output is the most expensive thing in the request (4x uncached input). A summary that names
      // a path which is neither in the span nor on disk is still written; the mismatch comes back as a
      // note on the same reply, which costs nothing and lets the next fold be better.
      const problems = validateSummary(text, items.map(item => item.text ?? '').join(' '), workspace)
      for (const problem of problems) notes.push(`summary: ${problem}`)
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
      if (base.role === 'assistant') {
        notes.push(
          `item ${base.seq} is an assistant reply, so it cannot be rewritten in place, only covered by a "replaces" span`
        )
        continue
      }
      // A real user message is never rewritten in place: even a shortened version edits the user's own
      // words, and an empty one erases an instruction while keeping its slot (R1). Summaries and other
      // plugin notes are editable history, so they still take this branch.
      if (isUserUtterance(base)) {
        return {
          reject: `item ${base.seq} is a user message; it is kept verbatim and in order (R1), so it cannot be rewritten in place. Leave it as {seq} or fold the blocks around it`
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
  const dropped = view.filter(item => knownSeqs.has(item.seq) && !kept.has(item.seq) && !claimed.has(item.seq))
  for (const item of dropped) {
    if (isUserUtterance(item)) {
      claimed.add(item.seq)
      notes.push(`item ${item.seq} is a user message, so it was kept verbatim (R1)`)
    } else if (item.role === 'tool') {
      claimed.add(item.seq)
      edits.push({ seq: item.seq, text: PRUNE_PLACEHOLDER, pos: position.get(item.seq) })
      notes.push(`item ${item.seq} is a tool result, so it was shortened to ${PRUNE_PLACEHOLDER} instead of removed`)
    } else if (item.role === 'assistant' && item.toolCalls !== undefined) {
      claimed.add(item.seq)
      notes.push(`item ${item.seq} carries tool calls whose results are still in your context, so it was kept`)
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
  const plan = { edits, ranges, adds, notes }
  const problem = pairingProblem(view, plan)
  if (problem !== undefined) return { reject: problem }
  return plan
}

/**
 * Commit a plan as durable surface replacements and appends, in surface order.
 * @param session - session receiving the replacements.
 * @param plan - the plan to apply.
 * @returns the number of committed operations.
 */
export function commitPlan(session, plan) {
  const operations = [
    ...plan.edits.map(edit => ({ kind: 'edit', ...edit })),
    ...plan.ranges.map(range => ({ kind: 'range', ...range }))
  ].sort((left, right) => left.pos - right.pos)
  let committed = 0
  for (const operation of operations) {
    if (operation.kind === 'edit') {
      const event = session.eventAt(operation.seq)
      if (event === undefined) continue
      if (event.type === 'tool/result') {
        session.append(
          'tool/result',
          {
            ...event.data,
            message: { ...event.data.message, content: [{ type: 'text', text: operation.text }] }
          },
          {
            surfaceOp: { op: 'replace', startSeq: operation.seq, endSeq: operation.seq },
            sourceEventSeqs: [operation.seq]
          }
        )
      } else {
        session.append(
          'user/message',
          {
            id: randomUUID(),
            role: 'user',
            content: [{ type: 'text', text: operation.text }],
            source: { kind: 'freehand-edit', form: 'notice', summary: 'rewritten by the model' }
          },
          {
            surfaceOp: { op: 'replace', startSeq: operation.seq, endSeq: operation.seq },
            sourceEventSeqs: [operation.seq]
          }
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
      const spanned = from >= 0 && to >= from ? nodes.slice(from, to + 1).map(Number) : operation.seqs
      const count = spanned.length
      const text =
        operation.text.trim().length > 0
          ? operation.text
          : `[context pruned: ${count} message${count === 1 ? '' : 's'}]`
      session.append(
        'user/message',
        {
          id: randomUUID(),
          role: 'user',
          content: [{ type: 'text', text }],
          source: {
            kind: 'freehand-prune',
            form: 'notice',
            summary:
              operation.folded === undefined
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
        source: { kind: 'freehand-edit', form: 'notice', summary: 'added by the model' }
      },
      { surfaceOp: 'append' }
    )
    committed += 1
  }
  return committed
}
