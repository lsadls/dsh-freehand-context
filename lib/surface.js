/**
 * The surface: what the model is sent, as ordered items with durable seqs.
 *
 * Everything the rest of the plugin numbers or renders goes through this module: the item shape
 * `buildItems` produces and the mirror's own survey lines `isSurveyItem` recognises. Sizing lives in
 * `lib/sizing.js`, block numbering and fold-range legality in `lib/blocks.js`, which reads the items
 * this module builds. The interface is deliberately narrow — items in, items and ranges out — so the
 * plan validator, the prompt renderer and the survey all agree by construction instead of by a shared
 * convention.
 *
 * @module lib/surface
 */
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'

/** Read one message's text. */
function textOf(content) {
  return content
    .filter(block => block.type === 'text')
    .map(block => block.text)
    .join('')
}

/** Sanitize a session id into a safe single path segment. */
function sanitizeSessionId(id) {
  return String(id)
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 64)
}

/** Resolve the session's context file path, isolating by session id when enabled; `~` expands to home. */
export function resolveContextPath(cwd, fileTemplate, sessionId, sessionScoped) {
  const safeId =
    sessionId !== undefined && sessionId !== null && String(sessionId).trim().length > 0
      ? sanitizeSessionId(sessionId)
      : ''
  let target = fileTemplate
  if (target.includes('{sessionId}')) {
    target = target.replaceAll('{sessionId}', safeId || 'default')
  } else if (sessionScoped !== false && safeId.length > 0) {
    const dir = dirname(target)
    const base = basename(target)
    target = dir === '.' ? join(safeId, base) : join(dir, safeId, base)
  }
  if (target === '~') return homedir()
  if (target.startsWith('~/')) return join(homedir(), target.slice(2))
  return isAbsolute(target) ? target : join(cwd, target)
}

// Survey lines are not evidence: `lib/blocks.js` skips them as a fold candidate and the
// block map marks them. Defined here because the item predicates live together.

/** The instruction the survey line opens with; the tool and the delegation trigger both match it. */
export const SURVEY_HEAD = 'Call fhcxt apply at next step'

// The plugin's own survey lines, current and legacy: `Call fhcxt apply at next step` / `fhcxt status:`
// are what this version writes, the `use fhcxt to compress now`, `Use fhcxt`, `[freehand]` and `CURATE`
// forms are what earlier ones wrote and still sit on old surfaces, where they must keep being recognised
// as survey lines rather than evidence. Older surfaces wrapped the line in `<fhcxt-reminder>` tags, so
// that opening tag stays an optional prefix and a line either way is recognised.
const SURVEY_LINE =
  /^(?:<fhcxt-reminder>\s*)?(?:Call fhcxt apply at next step(?=[ :|]|$)|use fhcxt to compress now(?=[ :|]|$)|Use fhcxt(?=[ :]|$)|fhcxt status: |\[freehand\] (?:CURATE NOW .*? \| )?turn \d+, step \d+|CURATE [Nn][Oo][Ww] .*|CURATE status: )/

/** True for the mirror's own survey lines; user text that merely starts with a marker is not one. */
export const isSurveyItem = item =>
  item !== null &&
  typeof item === 'object' &&
  item.role === 'user' &&
  SURVEY_LINE.test(typeof item.text === 'string' ? item.text : '')

// The host stamps every user-role message with `source.kind`: `user` for the person at the keyboard,
// anything else (`agent-instructions`, `skill-invocation`, `runtime-context`, the plugin's own notes)
// for a snapshot some component injected. Only the first is a real user utterance, and only it is kept
// verbatim: an injected snapshot is editable history, because a later snapshot supersedes the whole
// document and a consumed skill is dead weight. Missing `sourceKind` still means a real user message —
// legacy events and hand-built surfaces predate the field.
export const isUserUtterance = item => {
  if (item === null || typeof item !== 'object' || item.role !== 'user') return false
  if (isSurveyItem(item)) return false
  return item.sourceKind === undefined || item.sourceKind === null || item.sourceKind === 'user'
}

/**
 * True for a plugin note: a user-role message some component wrote in place of history the model
 * folded away (a committed fold, a retired snapshot, an in-place rewrite). It is not a user
 * utterance, so it may be folded, and it is already compressed, so folding it alone buys nothing.
 * The host stamps `source.kind`, so this predicate reads the stamp: a surface item never carries the
 * mirror's `replaces` field, and keying the mark on that field marked no real note at all.
 */
export const isPluginNote = item =>
  item !== null && typeof item === 'object' && item.role === 'user' && !isSurveyItem(item) && !isUserUtterance(item)

/** The host's kind for a workspace-instruction snapshot (`AGENTS.md` and its siblings). */
export const INSTRUCTION_KIND = 'agent-instructions'

// Reconciliation batches carry no intro, only per-file section headings (`changedSectionText` in
// dsh-agent-instructions); a full baseline always opens with one of its intros (or a budget line).
const INCREMENTAL_INSTRUCTION =
  /^(?:<system-reminder>\n)?(?:Workspace instruction budget [^\n]*\n\n)?(?:Updated instructions from:|Additional instructions from:|Instructions removed:)/

/**
 * True for a full workspace-instructions baseline, false for a per-file update (`Updated instructions
 * from: ...`) or a non-instruction item. A per-file update amends one file of the current baseline; it
 * does not supersede the baseline and must never displace it as the authority in force.
 */
export function isInstructionBaseline(item) {
  return (
    item !== null &&
    typeof item === 'object' &&
    item.sourceKind === INSTRUCTION_KIND &&
    !INCREMENTAL_INSTRUCTION.test(typeof item.text === 'string' ? item.text : '')
  )
}

/**
 * The seq of the instruction snapshot in force: the last full baseline on the surface.
 *
 * A full baseline supersedes every earlier baseline and every per-file update before it. Per-file
 * updates after that baseline are not the baseline itself and are neither protected as authority nor
 * allowed to retire it.
 * @param view - surface items.
 * @returns the seq of the baseline in force, or undefined when the surface carries none.
 */
export function instructionAuthority(view) {
  let authority
  for (const item of view) if (isInstructionBaseline(item)) authority = item.seq
  return authority
}

/** The host's kind for a skill invocation snapshot; its `source.name` is the skill's name. */
export const SKILL_KIND = 'skill-invocation'

/**
 * The host's kinds that re-send a whole document: a later copy supersedes every earlier one.
 *
 * Workspace instructions are re-sent whole; a skill invocation and a runtime-context block are the
 * same shape — the newest copy says what the model is working under, and the old one is dead weight.
 */
export const SNAPSHOT_KINDS = new Set([INSTRUCTION_KIND, SKILL_KIND, 'runtime-context'])

/** Longest skill description a note carries, in characters. */
const SKILL_DESCRIPTION_CHARS = 160

/**
 * The first sentence of a line, cut to `SKILL_DESCRIPTION_CHARS` with an ellipsis when it runs long.
 * A note stays in the request for the rest of the session, so a whole paragraph cannot ride in it.
 */
function firstSentence(line) {
  const match = line.match(/^(.+?[.!?。！？])(?:\s|$)/)
  const sentence = match === null ? line : match[1]
  if (sentence.length <= SKILL_DESCRIPTION_CHARS) return sentence
  return `${sentence.slice(0, SKILL_DESCRIPTION_CHARS - 1).trimEnd()}…`
}

/**
 * A skill's one-line description: the first sentence under its heading, in the instructions body.
 * The host wraps a skill in `<skill_content>`/`<skill_instructions>` and puts a `<skill_resources>`
 * block beside them, so the body is what follows the instructions tag when it is there and the whole
 * text otherwise, with the resources block and every markup line dropped.
 * @param text - the skill snapshot's text.
 * @returns the description on one line, or '' when the text carries none.
 */
function skillDescription(text) {
  if (typeof text !== 'string') return ''
  const wrapped = text.match(/<skill_instructions>([\s\S]*?)<\/skill_instructions>/)
  const body = (wrapped === null ? text : wrapped[1]).replace(/<skill_resources>[\s\S]*?<\/skill_resources>/g, '')
  for (const line of body.split('\n')) {
    const trimmed = line.trim()
    if (trimmed.length === 0 || trimmed.startsWith('#') || trimmed.startsWith('<')) continue
    return firstSentence(trimmed)
  }
  return ''
}

/**
 * Snapshot items to retire, with the line each leaves behind.
 *
 * Only the last copy of each kind is in force, and nothing is retired until that copy is inside
 * `knownSeqs`: before the model has read it, the older copy is what the model is working under.
 * Retiring them is the plugin's housekeeping rather than a judgement, so no prompt rule asks for it.
 * An older copy leaves nothing behind; the newest skill invocation is kept as its name and one-line
 * description — a consumed skill's text is dead weight, but which skill was loaded and what it was for
 * is worth a line — and the newest copy of any other kind is kept whole, so it is not retired at all.
 * @param view - surface items.
 * @param knownSeqs - seqs the model has seen.
 * @returns Map of seq to the note text, '' when the retired snapshot leaves nothing.
 */
export function retiredSnapshots(view, knownSeqs) {
  const latest = new Map()
  for (const item of view) {
    if (!SNAPSHOT_KINDS.has(item.sourceKind)) continue
    if (item.sourceKind === INSTRUCTION_KIND && !isInstructionBaseline(item)) continue
    latest.set(item.sourceKind, item.seq)
  }
  const retired = new Map()
  for (const item of view) {
    if (item.sourceKind === INSTRUCTION_KIND) {
      // A newer read baseline supersedes both earlier baselines and earlier per-file updates; an
      // update after the baseline is still live context and is left to ordinary folding.
      const baseline = latest.get(INSTRUCTION_KIND)
      if (baseline !== undefined && item.seq < baseline && knownSeqs.has(item.seq) && knownSeqs.has(baseline)) {
        retired.set(item.seq, '')
      }
      continue
    }
    const last = latest.get(item.sourceKind)
    if (last === undefined || !knownSeqs.has(item.seq)) continue
    if (item.seq !== last) {
      if (knownSeqs.has(last)) retired.set(item.seq, '')
      continue
    }
    const name = item.sourceKind === SKILL_KIND && typeof item.skillName === 'string' ? item.skillName : ''
    if (name.length === 0) continue
    const description = skillDescription(item.text)
    retired.set(item.seq, description === '' ? `skill: ${name}` : `skill: ${name} — ${description}`)
  }
  return retired
}

/**
 * One event rendered as a mirror item, or null when it carries no model message: system/developer
 * messages are hidden from the mirror, and an event whose message the session cannot derive is
 * skipped. `recall` uses the same function on the original events, so recalled text and surface text
 * are shaped identically.
 * @param event - session event.
 * @param derive - `session.deriveEventMessage`, bound to the session.
 * @param maxItemChars - cut text longer than this; 0 keeps everything.
 * @param seq - item seq; defaults to the event's own seq.
 * @returns the item, or null.
 */
export function itemOf(event, derive, maxItemChars, seq = event?.seq) {
  if (event === undefined || event === null) return null
  let message
  try {
    message = derive(event)
  } catch {
    return null
  }
  if (message === null || message === undefined) return null
  if (message.role === 'system' || message.role === 'developer') return null
  const content = Array.isArray(message.content) ? message.content : []
  const item = { seq: Number(seq), role: message.role }
  if (message.source?.kind !== undefined && message.source?.kind !== null) {
    item.sourceKind = String(message.source.kind)
  }
  if (item.sourceKind === SKILL_KIND && typeof message.source?.name === 'string' && message.source.name.length > 0) {
    item.skillName = message.source.name
  }
  if (message.role === 'tool') {
    const callId = message.source === undefined ? undefined : message.source.callId
    item.callId = callId === undefined ? null : String(callId)
    if (message.isError === true) item.isError = true
  }
  let text = textOf(content)
  if (maxItemChars > 0 && text.length > maxItemChars) {
    text = `${text.slice(0, maxItemChars)}\n[truncated in this file only: ${text.length - maxItemChars} more characters]`
  }
  item.text = text
  if (message.role === 'assistant') {
    const calls = content
      .filter(block => block.type === 'tool-call')
      .map(block => ({ id: String(block.id), name: block.name, arguments: block.arguments }))
    if (calls.length > 0) item.toolCalls = calls
  }
  return item
}

/**
 * Mirror the current model-visible surface as editable items.
 * @param session - session whose surface is read.
 * @param maxItemChars - per-item text cap for this file only; 0 keeps everything.
 * @returns items in surface order, each carrying its durable seq.
 */
export function buildItems(session, maxItemChars) {
  const items = []
  for (const seq of [...session.surface.nodes]) {
    const item = itemOf(session.eventAt(seq), event => session.deriveEventMessage(event), maxItemChars, seq)
    if (item !== null) items.push(item)
  }
  return items
}

/**
 * Check one `replaces` span keeps every tool call with the result that answers it.
 * @param items - the surface items the span covers, in order.
 * @returns the reason to refuse the span, or undefined.
 */
export function rangePairingProblem(items) {
  const calls = new Map()
  const results = new Map()
  for (const item of items) {
    if (item.role === 'assistant') {
      for (const call of item.toolCalls ?? []) calls.set(call.id, item.seq)
    } else if (item.role === 'tool' && item.callId !== null && item.callId !== undefined) {
      results.set(item.callId, item.seq)
    }
  }
  for (const [id, seq] of calls) {
    if (!results.has(id)) {
      return `this span covers the tool call "${id}" at item ${seq} but not the result answering it; widen the span to include that result, or shrink it to leave the pair outside`
    }
  }
  for (const [id, seq] of results) {
    if (!calls.has(id)) {
      return `this span covers the tool result for "${id}" at item ${seq} but not the assistant item that called it; widen the span to include that call, or shrink it`
    }
  }
  return undefined
}

/** Compact token counts: 12345 -> 12.3k. */
export function short(number) {
  if (!Number.isFinite(number)) return '?'
  if (number < 1000) return String(Math.round(number))
  if (number < 1000000) return `${(number / 1000).toFixed(number < 10000 ? 1 : 0)}k`
  return `${(number / 1000000).toFixed(2)}M`
}

/** A signed compact count: +8.7k, -3.1k, +120. */
export function signedShort(number) {
  const rounded = Math.round(number)
  if (rounded === 0) return '0'
  return `${rounded > 0 ? '+' : '-'}${short(Math.abs(rounded))}`
}

/**
 * The harness's system/tools/message split for a session, or null when unavailable.
 *
 * `getProjections` wraps every projection in `{asOfSeq, values, meta}`; reading `read.contextBreakdown`
 * instead of `read.values.contextBreakdown` returns undefined on every step, which silently leaves
 * `state.survey.breakdown` at null. The unwrap lives here so the `survey` action and the survey line share it.
 */
export function contextBreakdown(session, projections) {
  if (projections === null || projections === undefined) return null
  try {
    const read =
      typeof projections.getProjections === 'function'
        ? projections.getProjections(session, ['contextBreakdown'])
        : projections.snapshot(session, ['contextBreakdown'])
    const value = read?.values?.contextBreakdown
    if (value === null || value === undefined) return null
    const { systemTokens, toolsTokens, messageTokens } = value
    if (![systemTokens, toolsTokens, messageTokens].every(count => Number.isFinite(count))) return null
    return { systemTokens, toolsTokens, messageTokens }
  } catch {
    return null
  }
}

export function grouped(number) {
  return Math.round(number).toLocaleString('en-US')
}
