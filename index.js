/**
 * Freehand context: the conversation as a file the model can edit, plus a notice line on the steps
 * that must curate or that report a status.
 *
 * This is the DeepSeek Harness port of Microsoft Research's Freehand harness (arXiv:2612.02442).
 * Upstream Freehand keeps a short descriptive prompt, one shell, and (a) its own editable
 * transcript plus (b) a per-turn status footer carrying the context size. This fork is the context
 * half only: it supplies (a) and (b), and leaves the prompt, the tool face, and the approval rules to
 * whichever profile mounts it.
 *
 * A DSH request is immutable (`buildRequest` freezes it), so a transcript file cannot replace the
 * request. Instead the file mirrors the session surface, and an edit becomes an ordinary durable
 * surface replacement of the kind the compaction plugins use: one node rewritten in place, or a
 * contiguous span swapped for one message of the model's own text. Those edits are replay-safe,
 * visible in the UI, and priced by the token meter, so the model sees its own context shrink in the
 * very next step.
 *
 * On a step that must curate or that reports a status, one user-role notice line is appended:
 * the trigger, the aim, the fold shape, or the edit status. It is a normal message, so the model may
 * keep it, shorten it, or prune it like anything else in its context; a silent step appends nothing.
 *
 * Three properties of the surface keep the file honest, and this module enforces them:
 *
 * - A `replaces` span is resolved against the CURRENT surface, in surface order, never by counting
 *   sequence numbers; `sourceEventSeqs` is exactly the nodes that span covers, which is what replay
 *   needs to rebuild the replacement. A second edit over a node produced by a first edit therefore
 *   works: that node is simply the next link in the chain.
 * - A span may not separate an assistant tool call from the result that answers it (the provider
 *   rejects such a request), so a span containing one side must contain the other.
 * - Items appended after the model last read the file are never treated as deleted by it, and a
 *   `seq` the model could not have seen is refused rather than guessed at.
 *
 * @module dsh-freehand-context
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'freehand-context'

const DEFAULTS = {
  /**
   * Diagnostic logging for the meter verdict, the delegated fold, and every file edit. Off by default:
   * a fold logs its whole plan, and a curating step logs twice (probe, then after the fold).
   */
  debug: false,
  /**
   * Context file. `~` expands to the home directory, a relative path resolves against the session
   * working directory, and `{sessionId}` is replaced when present.
   */
  file: '~/.dsh/fhcxt/context.json',
  /** Isolate each session under `<dir>/<sessionId>/context.json`; a fork gets its own id, so it never shares a mirror. */
  sessionScoped: true,
  /** Emit the notice line when curation is due or a status is fresh; `false` keeps the file and drops every notice. */
  meter: true,
  /** Longest text one item keeps in the file; 0 keeps everything. */
  maxItemChars: 0,
  /** Longest `recall` reply in characters before it is cut with an explicit marker; 0 = uncapped. */
  recallMaxChars: 8000,
  /** Context size in tokens at which the notice fires `over budget:`; 0 disables the trigger. */
  curateAtContext: 0,
  /** Growth in tokens since the last curation (or the first request) that triggers the same line. 0 disables it. */
  curateSinceEdit: 0,
  /** Steps (meter renderings) after which a standing `over budget:` fires again without growth; 0 = only on growth. */
  curateRepeatSteps: 0,
  /**
   * What a firing `over budget:` aims at, as a fraction of the current surface, capped at half the
   * `curateAtContext` line; a growth-only firing aims at the last curation's baseline instead. A span folded into a summary
   * keeps the conclusions, the paths and the commands, so it stays correct far below the point where
   * rewriting the transcript would stop being one (measured on this machine: 128k -> 16k read as well
   * as 128k -> 100k). A shallow fold is also the expensive shape: the surface comes back over the line
   * next step and pays a second cache break for the second pass.
   */
  curateAimRatio: 0.125,
  /**
   * Let the plugin run the curation itself when the meter asks for one: one auxiliary model call
   * proposes fold ranges, the plugin validates them through the same `adopt()` path a file edit takes,
   * and the step's notice carries the resulting `fhcxt status:` line instead of asking the model to
   * edit the file by hand. Off by default: it needs a provider and model that can answer.
   */
  curateDelegation: false,
  /** Provider route for the auxiliary curation call. Empty disables the delegation. */
  curateDelegationProvider: '',
  /** Model for the auxiliary curation call. Empty disables the delegation. */
  curateDelegationModel: '',
  /**
   * Output cap for the auxiliary curation call. Reasoning comes before the JSON object, so the cap
   * covers both: 4000 was spent entirely on reasoning by the free pool and came back
   * `502 empty reply (cut at its length)`.
   */
  curateDelegationMaxTokens: 32000,
  /**
   * Wall-clock budget for the auxiliary curation call; a timeout leaves the step's notice untouched.
   * A free pool that spends its budget on reasoning before writing the plan has been measured at 77s
   * for a 100-item context, so the default is generous rather than tight.
   */
  curateDelegationTimeoutMs: 150000,
  /**
   * Request header stamped on the auxiliary call, and its value. magpie-style gateways read this to
   * route a call onto the free pool; a blank header leaves the request unmarked.
   */
  curateDelegationHeader: 'x-claude-code-agent-id',
  curateDelegationAgentId: 'freehand-curate'
}

/**
 * Purpose stamped on the auxiliary curation call. Declared purposes live in the Host's
 * `LlmRequestPurposeMap`, but the value is a plain string at runtime, so a linked JS plugin can mint
 * its own; the request-header listener below matches on it.
 */
const CURATE_PURPOSE = 'freehand-curate'

const HOW_TO_EDIT = [
  'This file mirrors your context: the messages the model will be sent, in order, with durable ids. Edit it with any tool (bash, python, jq, sed) to manage your own memory.',
  'Change an item\'s "text" to replace that message in place. What you delete there is gone from your context, so shorten what you no longer need.',
  'To swap a whole span of consecutive items for one message of your own, add an item with "replaces": [startSeq, endSeq] and the "text" that should stand in its place. Both ids must be items listed below, and "startSeq" must come first. Dropping items without a "replaces" entry also works: the framework folds each run of dropped items into one short note.',
  'Everything you fold into one "replaces" span must stay together: if the span contains an assistant item with "toolCalls", it must also contain the tool results answering those calls, and the other way round. Otherwise the request would carry a tool call without its result and be rejected.',
  'A tool result can be shortened in place but never removed (a dropped one becomes a short placeholder, because its call is still in your context); an assistant reply cannot be rewritten in place, only covered by a "replaces" span; an item you add must have role "user".',
  'Existing items cannot be moved past one another in place. To reorganize a section, use "replaces": [startSeq, endSeq] to rewrite that span in the order you want.',
  'Ids come from the surface: after an edit lands, the replacement keeps living as a new item with a new "seq", and the next version of this file lists it. Items added after you last read this file are kept as they are and cannot be rewritten until the next mirror, so run fhcxt survey for the current ids instead of guessing one.',
  'Your edit applies before the next model call. An invalid edit is refused as a whole and named in the meter line after "status"; nothing is overwritten, so fix the file and it applies on the next turn.'
]

/** Text left where a tool result was dropped. */
const PRUNE_PLACEHOLDER = '[pruned]'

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

/**
 * Mirror the current model-visible surface as editable items.
 * @param session - session whose surface is read.
 * @param maxItemChars - per-item text cap for this file only; 0 keeps everything.
 * @returns items in surface order, each carrying its durable seq.
 */
/**
 * Ask the auxiliary model for fold ranges rather than for a whole `items` array: the model cannot be
 * trusted to reproduce hundreds of seqs in order, and the plugin can rebuild that order itself. The
 * listing below is deliberately terse — seq, role, size, and a preview — because the plan only needs
 * to know what each range contains.
 */
/**
 * Smallest foldable units in view order: an assistant call plus the results answering it is one block.
 *
 * This is the same rule `blockRanges()` applies to the file, and it has to be: the
 * delegated prompt numbers blocks, the model answers in block numbers, and the survey action shows the
 * same numbers. A per-item listing used to number items instead, so `#7` in the prompt named a
 * different span than `#7` in the survey table — a plan that read correctly folded the wrong thing.
 */
// Meter lines are not evidence: `tailHint` skips them as a fold candidate and the
// block map marks them. Defined here because `blockRanges` needs it and it used to live below every
// consumer.
/** Status texts that report a refused edit: the only ones worth announcing once, not per step. */
const REFUSAL_STATUS = /^(?:context edit not applied|curate delegation rejected the plan): /

// The plugin's own notices, current and legacy: `fhcxt reminder:` / `fhcxt status:` are what this
// version writes, the `[freehand]`/`CURATE` forms are what earlier ones wrote and still sit on old
// surfaces, where they must keep being recognised as notices rather than evidence.
const METER_LINE =
  /^(?:Use fhcxt(?=[ :]|$)|fhcxt status: |\[freehand\] (?:CURATE NOW .*? \| )?turn \d+, step \d+|CURATE [Nn][Oo][Ww] .*|CURATE status: )/

/** True for the mirror's own meter lines; user text that merely starts with a marker is not one. */
export const isMeterItem = item =>
  item !== null &&
  typeof item === 'object' &&
  item.role === 'user' &&
  METER_LINE.test(typeof item.text === 'string' ? item.text : '')

export function blockRanges(view) {
  const ranges = []
  let index = 0
  while (index < view.length) {
    const item = view[index]
    const pending = new Set((item.toolCalls ?? []).map(call => call.id).filter(id => id !== undefined && id !== null))
    let end = index
    while (pending.size > 0 && end + 1 < view.length) {
      const next = view[end + 1]
      if (next.callId === undefined || next.callId === null || !pending.has(next.callId)) break
      pending.delete(next.callId)
      end += 1
    }
    ranges.push({ start: index, end, meter: isMeterItem(item) })
    index = end + 1
  }
  return ranges
}

/**
 * The fold shape the meter names: every foldable block, first to last. Context is a summary chain, so a
 * block no summary swallowed stays in the request and is re-sent forever; a short suffix that merely
 * reaches `aim` leaves the oldest evidence behind and buys one more meter line. The hint therefore
 * names the whole span. `(Xk re-sent)` counts everything from its start down: those blocks lose their
 * cache, which is the accepted price of a surface that stays small.
 * @param view - surface items.
 * @returns `hint:#a-#b (Xk re-sent)`, or '' when the surface has no foldable block.
 */
export function tailHint(view) {
  if (!Array.isArray(view) || view.length === 0) return ''
  const table = blockRanges(view)
  // Meter blocks are not fold endpoints (`docs/learn/the-meter-line.md`): they are dropped here even
  // though they count in the figure below, because cache is matched by prefix and a meter line inside
  // that prefix is re-sent with the fold.
  const foldable = table.map((_, index) => index + 1).filter(number => table[number - 1].meter !== true)
  if (foldable.length === 0) return ''
  const start = foldable[0]
  const end = foldable[foldable.length - 1]
  const reSent = view.slice(table[start - 1].start).reduce((sum, item) => sum + tokensOf(item), 0)
  return `hint:#${start}-#${end} (${short(reSent)} re-sent)`
}

/**
 * What a plan leaves below its last folded block, in the same shape `tailHint` reports: the blocks
 * that are still in context but will be re-sent uncached because of the fold. A delegated plan is
 * produced by a model that never sees a cache bill, so the plugin states the cost in `fhcxt status`.
 * @param view - surface items the plan was built from.
 * @param folds - `[{ fromBlock, toBlock }]`.
 * @returns a note fragment, or '' when the plan already folded through to the end.
 */
export function cacheTailNote(view, folds) {
  if (!Array.isArray(view) || !Array.isArray(folds) || folds.length === 0) return ''
  const ranges = blockRanges(view)
  const last = folds.reduce((max, fold) => Math.max(max, Number(fold.toBlock ?? 0)), 0)
  if (!(last > 0) || last >= ranges.length) return ''
  const tail = ranges.slice(last).reduce((sum, range) => {
    const group = view.slice(range.start, range.end + 1)
    return sum + group.reduce((inner, item) => inner + tokensOf(item), 0)
  }, 0)
  if (tail <= 0) return ''
  return `; cache break leaves #${last + 1}-#${ranges.length} (${short(tail)}) re-sent uncached`
}

export function curationPrompt(view, options, ranges) {
  // `ret:#m` needs the block that issued the call, so index callIds before rendering: the model cannot
  // honour "never split a call from its result" while the listing hides which result answers which
  // call, and it violated that rule on every large listing.
  const blockOfIndex = new Map()
  ranges.forEach((range, index) => {
    for (let at = range.start; at <= range.end; at += 1) blockOfIndex.set(at, index + 1)
  })
  const callerOf = new Map()
  view.forEach((item, index) => {
    for (const call of item.toolCalls ?? []) callerOf.set(call.id, blockOfIndex.get(index))
  })
  const lines = ranges.map((range, index) => {
    const group = view.slice(range.start, range.end + 1)
    const head = group[0]
    const chars = group.reduce((sum, item) => sum + tokensOf(item), 0)
    const roles = group.map(item => item.role).join('+')
    const marks = []
    const calls = head.toolCalls ?? []
    if (calls.length > 0) marks.push(`calls:${calls.length}`)
    for (const item of group) {
      if (item.role !== 'tool' || item.callId === null || item.callId === undefined) continue
      const caller = callerOf.get(item.callId)
      marks.push(caller === undefined ? 'ret:?' : `ret:#${caller}`)
    }
    const tag = marks.length > 0 ? ` ${marks.join(' ')}` : ''
    const preview = group
      .map(item => (item.text ?? '').replace(/\s+/g, ' ').trim())
      .filter(text => text.length > 0)
      .join(' ')
      .slice(0, 120)
    return `#${index + 1} ${roles}${tag} ${Math.round(chars)} ${preview}`
  })
  return [
    // The pairing rule is the one a free model keeps violating, and it cannot be applied without
    // working through the `calls:N`/`ret:#m` marks: an earlier "Do not reason" line (added to stop a
    // 1200-token budget being eaten by reasoning) made the model answer the first plausible range and
    // split call/result pairs. The budget is now 32000, so the reasoning is welcome — only the output
    // format is constrained.
    'Work out the pairing before answering: for each range you propose, every `calls:N` block inside it must have all N of its results inside it, and every `ret:#m` inside it must have block m inside it. Then answer with one JSON object and nothing else.',
    "You compress a coding agent's context. Below is its current context in file order: one line per block, `#block role [calls:N|ret:#m] tok preview`. A block is one assistant turn together with the tool results that answer its calls — the smallest unit that can be folded, and the same unit the survey action prints. Block numbers run 1..N from top to bottom.",
    'A line marked `calls:N` is an assistant block that issued N tool calls; `ret:#m` is the tool result answering the call in block m; `ret:?` answers a call that is no longer listed and has no partner constraint.',
    'Rules are `docs/curation-rules.md` R1-R5; this listing and the JSON shape are the only things not written there.',
    // Fold by default, keep as the exception: a plan that only folds the two biggest blocks answers
    // "get under the line" and leaves the surface one step away from the same trigger, which is how a
    // 130k surface was compressed to 100k and asked again. The judgement is not size but whether a
    // later step needs the exact bytes (R4), which is the one thing a summary cannot carry.
    'Fold by default. R4 names the four kinds of block that must stay as text: exact diffs, error text, code waiting to be pasted, and hashes or byte-exact values. Everything else folds — tool logs, file dumps, repeated survey output, finished investigations — however large or small.',
    "Keep (R1/R2): the user's original instructions, conclusions and evidence still in use, and existing summaries. The last few blocks are the step you are in: leave them unless their output is already concluded — folding them leaves you without what you just did.",
    'Rules: "from" and "to" are block numbers from this list, read in the listed top-to-bottom order — they are NOT seq numbers, and seqs are not monotone in file order; from <= to; ranges must not overlap; a range must contain at least one tool item; a range containing `ret:#m` must also contain block m, and a range containing `calls:N` must contain all N of its results — so a range never ends on a `calls:N` block.',
    // The cache rule is stated as a shape, not as a preference: a request reuses the prompt cache only up
    // to the earliest block it folds, so the model's habitual "fold one small middle range" pays the whole
    // tail once and keeps it — which is how a session folded three early spans, left 60% of the surface
    // below them, and then paid for four more folds in later steps.
    'Prompt cache (R5): a request reuses the cached prefix only up to the earliest block you fold, and every block below that point is re-sent uncached while still counting against the window. So answer with one of two shapes: (a) one range that ends at the last block — nothing below it, so the fold costs its summary alone; or (b) if the first range starts early, fold every block you have concluded down to that same block in this answer. Never fold a small middle range and leave large concluded blocks below it, and never split the folds across several answers.',
    // R3: the summary is the smallest sufficient set, not a shortened copy. The three parts are
    // checked by `validateSummary`, and a reply that misses them is reported as a note on the applied
    // fold — never refused, because a refused plan costs the delegate a whole extra call.
    // The length is only a target stated here: a hard cap made the model re-send the same summary
    // until it fit, and each round costs more output than the extra cached input.
    `Answer with one JSON object and nothing else: {"folds":[{"from":<block>,"to":<block>,"summary":"<a target length from the folded span's total tokens: ${summaryTiersText()}. Aim near it but prefer carrying a conclusion over hitting it. Three parts: 'open: <optional: existing paths or commands the agent ran, comma separated; omit when the fold is pure cleanup>' then 'next: <the remaining work>' then the conclusion, as short as it needs to be. Paths and commands in the conclusion should appear verbatim in the folded text; next: is exempt; a mismatch is reported as a note, not a refusal.>"}]}`,
    'An empty folds array is a valid answer when nothing is worth folding.',
    '',
    ...lines
  ].join('\n')
}

/** Pull the plan out of a model reply, tolerating fences and prose around the object. */
export function parseCurationPlan(text, view, ranges) {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return { reject: 'the reply carried no JSON object' }
  let document
  try {
    document = JSON.parse(text.slice(start, end + 1))
  } catch (error) {
    return { reject: `the reply is not valid JSON (${error.message})` }
  }
  if (document === null || typeof document !== 'object' || !Array.isArray(document.folds)) {
    return { reject: 'the reply has no "folds" array' }
  }
  // Endpoints are 1-based block numbers from the listing, not seqs: seqs are not monotone in file
  // order (a tool result can carry a lower seq than the call it answers), so a numeric seq range names
  // a span that may not exist as a contiguous run of the file. Blocks are positions, so contiguity is
  // structural. The block table comes from `blockRanges`, the same one the prompt was rendered from,
  // so a number the model read always resolves to the span it saw.
  const blockOf = value => {
    if (typeof value === 'number' && Number.isInteger(value)) return value - 1
    if (typeof value === 'string') {
      const trimmed = value.trim().replace(/^#/, '')
      if (/^\d+$/.test(trimmed)) return Number(trimmed) - 1
    }
    return -1
  }
  const folds = []
  let previousEnd = -1
  let previousTo = 0
  for (const entry of document.folds) {
    if (entry === null || typeof entry !== 'object') return { reject: 'every fold must be an object' }
    const { from, to } = entry
    const summary = typeof entry.summary === 'string' ? entry.summary.trim() : ''
    const startBlock = blockOf(from)
    const endBlock = blockOf(to)
    if (startBlock < 0 || startBlock >= ranges.length || endBlock < 0 || endBlock >= ranges.length) {
      return {
        reject: `fold ${JSON.stringify(from)}-${JSON.stringify(to)}: an endpoint is not a block number in the list (1..${ranges.length})`
      }
    }
    const label = `fold #${startBlock + 1}-#${endBlock + 1}`
    if (startBlock > endBlock) return { reject: `${label} is backwards` }
    const startIndex = ranges[startBlock].start
    const endIndex = ranges[endBlock].end
    if (summary.length === 0) return { reject: `${label}: the summary is empty` }
    if (startIndex <= previousEnd)
      return { reject: `${label} overlaps the fold that ends at #${previousTo}; start this one at #${previousTo + 1}` }
    previousEnd = endIndex
    previousTo = endBlock + 1
    const items = view.slice(startIndex, endIndex + 1)
    if (!items.some(item => item.role === 'tool')) return { reject: `${label} contains no tool item` }
    const problem = rangePairingProblem(items)
    if (problem !== undefined) return { reject: `${label}: ${problem}` }
    folds.push({
      start: startIndex,
      end: endIndex,
      fromBlock: startBlock + 1,
      toBlock: endBlock + 1,
      from: view[startIndex].seq,
      to: view[endIndex].seq,
      summary
    })
  }
  return { folds }
}

/**
 * Turn fold ranges into the `items` array the file format uses: every item outside a fold is kept by
 * `seq`, and a fold becomes one `replaces` entry at the position of its first item. `planEdits()`
 * accepts a `replaces` entry wherever it appears, but keeping the array in context order is what makes
 * the result readable to the model on the next turn.
 */
export function foldsToItems(view, folds) {
  const byStart = new Map(folds.map(fold => [fold.start, fold]))
  const items = []
  for (let index = 0; index < view.length; index += 1) {
    const fold = byStart.get(index)
    if (fold !== undefined) {
      items.push({ replaces: [fold.from, fold.to], text: fold.summary })
      index = fold.end
      continue
    }
    items.push({ seq: view[index].seq })
  }
  return items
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
function itemOf(event, derive, maxItemChars, seq = event?.seq) {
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

function buildItems(session, maxItemChars) {
  const items = []
  for (const seq of [...session.surface.nodes]) {
    const item = itemOf(session.eventAt(seq), event => session.deriveEventMessage(event), maxItemChars, seq)
    if (item !== null) items.push(item)
  }
  return items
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
 * Check one `replaces` span keeps every tool call with the result that answers it.
 * @param items - the surface items the span covers, in order.
 * @returns the reason to refuse the span, or undefined.
 */
function rangePairingProblem(items) {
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

/**
 * Turn an edited file into the surface operations to commit, or into the reason to refuse it.
 * Every id is resolved against `view`, the current surface in surface order; `knownSeqs` holds the
 * ids the model actually saw, so a guess at a newer id is refused instead of silently applied.
 * @param view - the current surface items.
 * @param document - the model's edited document.
 * @param knownSeqs - ids present in the version of the file the model last read.
 * @param options - resolved plugin options.
 * @returns `{ edits, ranges, adds, notes }`, or `{ reject }` when the edit cannot be applied.
 */
// `docs/curation-rules.md` R3: the target scales with what was folded, because the two errors cost
// different amounts. A 3k span cannot fill 600 chars without padding — that text then re-sends every
// turn as dead weight. A 55k span needs ~1000 chars to carry its conclusions (measured on this repo's
// own session, where a 600 cap would have dropped three of seven findings into `open:` re-reads at
// 3-5k tokens each). Tiers are on the span's tokens: the one quantity the model can read off `--map`.
// A target, not a cap: enforcing it bought re-sends of the same summary until it fit (three rounds on
// one fold here), and one extra round costs more output than the extra text costs cached input.
const SUMMARY_TIERS = [
  [5_000, 250],
  [20_000, 450],
  [Infinity, 900]
]

/** The same tiers as a phrase a prompt can carry: a target for the delegate, not a rule `validateSummary` enforces. */
export function summaryTiersText() {
  const parts = []
  let low = 0
  for (const [limit, chars] of SUMMARY_TIERS) {
    const range = limit === Infinity ? `more than ${low}` : low === 0 ? `up to ${limit}` : `${low}-${limit}`
    parts.push(`${range} tok -> ${chars} chars`)
    low = limit
  }
  return parts.join(', ')
}
// A command is recognised by its first word; the folded text then has to contain it verbatim, which is
// what catches a summary that invents a command the agent never ran.
const COMMAND_RE = /^(?:rg|sed|cat|python3?|git|fd|bun|uv|node|curl|zsh|bash|jq|ls|wc|head|tail|diff)\b/
// Paths in a conclusion line. Checked by basename against the folded text, so `./x/y.py` and `x/y.py`
// both pass and a path the model only remembers approximately still fails.
// Only a name with a whitelisted extension counts as a path in a conclusion line. Two looser forms
// were tried and both misfire on prose: `[./]` matched decimals ("ran in 4.2s" named a path `4.2`), and
// requiring a `/` matched a slash-separated phrase ("persona/tools.restrict/"). A path without an
// extension still reaches the reader through `open:`, which is checked by `existsSync` instead.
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
 * @param workspace - base for the `open:` existence check.
 * @returns a list of problems, reported as notes by the caller.
 */
export function validateSummary(summary, origin, workspace = process.cwd()) {
  const problems = []
  const opens = fieldItems(summary, 'open')
  const next = fieldItems(summary, 'next')
  // `open:` is optional: a fold that is pure cleanup has nothing worth pointing back at, and demanding
  // one item makes the model invent a path — the exact fabrication the pointer exists to prevent. The
  // `recall` is the fallback. When given, it is still checked.
  if (next === null) problems.push('summary needs a `next:` line (R3): future work')
  const flat = normalizeText(origin)
  for (const item of opens ?? []) {
    if (COMMAND_RE.test(item)) {
      if (!flat.includes(normalizeText(item))) problems.push(`\`open:\` command is not in the folded text: ${item}`)
      continue
    }
    // Existence only. `open:` is a retrieval pointer, and the file it names routinely lives in a
    // block that is *not* being folded — requiring it verbatim in the span refused correct summaries
    // and cost a second round each time (R3 is about pointers, not provenance).
    const path = item.split(':')[0].trim()
    if (!existsSync(resolve(workspace, path)) && !existsSync(path))
      problems.push(`\`open:\` path does not exist: ${path}`)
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

/**
 * Every fold of this session, read from the session log instead of a side archive.
 *
 * The log already keeps the original events: a replacement event names its span and the seqs it
 * replaced, and those events stay in the log after leaving the surface. Each `replace` op is one fold
 * `{seq, startSeq, endSeq, sourceEventSeqs}`, where `seq` is the replacement event's own seq. Cached
 * by `session.seq`, since folds only appear when the log grows.
 * @returns `{atSeq, events, folds}`; events are the log slice the index was built from.
 */
async function foldIndex(session, state) {
  const atSeq = Number(session.seq)
  if (state.recallIndex !== null && state.recallIndex !== undefined && state.recallIndex.atSeq === atSeq) {
    return state.recallIndex
  }
  const events = await session.readEvents(0, atSeq)
  const folds = []
  for (const event of events) {
    const op = event?.surfaceOp
    if (op === null || typeof op !== 'object' || op.op !== 'replace') continue
    folds.push({
      seq: Number(event.seq),
      startSeq: Number(op.startSeq),
      endSeq: Number(op.endSeq),
      sourceEventSeqs: Array.isArray(event.sourceEventSeqs) ? event.sourceEventSeqs.map(Number) : []
    })
  }
  const index = { atSeq, events, folds }
  state.recallIndex = index
  return index
}

/** One original item of a fold, headed by its seq and role; tool-call arguments stay attached. */
function renderRecallItem(item) {
  const calls =
    Array.isArray(item.toolCalls) && item.toolCalls.length > 0
      ? `\n${item.toolCalls.map(call => `- call ${call.id} ${call.name} ${call.arguments}`).join('\n')}`
      : ''
  return `## seq ${item.seq} [${item.role}]${calls}\n${item.text ?? ''}`
}

/** Cut recall output at `maxChars` with an explicit marker instead of shortening it silently. */
function clipRecall(text, maxChars) {
  if (maxChars <= 0 || text.length <= maxChars) return text
  const omitted = text.length - maxChars
  return `${text.slice(0, maxChars)}\n[recall truncated: ${omitted} more characters; ask with {seq} for one item, or pass maxChars: 0 for the whole output]`
}

export function planEdits(view, document, knownSeqs, options, workspace = process.cwd()) {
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
      // An empty `text` shortens a tool result to `[pruned]`, which is a fold of its content. Doing that
      // to a user message erases an instruction while keeping its slot: R1 keeps user messages by
      // default, and a rewritten user message is the model editing its own orders.
      if (base.role === 'user' && text.trim().length === 0) {
        return {
          reject: `item ${base.seq} is a user message; it cannot be emptied (R1). Rewrite it, or fold the span around it`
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
    if (item.role === 'tool') {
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
function commitPlan(session, plan) {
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

/** Fold the session's provider usage since the last scan. */
function scanUsage(session, state) {
  const limit = Number(session.seq)
  for (let seq = state.scannedSeq; seq < limit; seq += 1) {
    const event = session.eventAt(seq)
    if (event === undefined) continue
    if (event.type !== 'assistant/message') continue
    const usage = event.data.usage
    if (usage === undefined || usage === null) continue
    state.lastStepInput = (usage.inputTokens ?? 0) + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
  }
  state.scannedSeq = limit
}

/** Compact token counts: 12345 -> 12.3k. */
function short(number) {
  if (!Number.isFinite(number)) return '?'
  if (number < 1000) return String(Math.round(number))
  if (number < 1000000) return `${(number / 1000).toFixed(number < 10000 ? 1 : 0)}k`
  return `${(number / 1000000).toFixed(2)}M`
}

/** A signed compact count: +8.7k, -3.1k, +120. */
function signedShort(number) {
  const rounded = Math.round(number)
  if (rounded === 0) return '0'
  return `${rounded > 0 ? '+' : '-'}${short(Math.abs(rounded))}`
}

/** Whole numbers with thousands separators. */
/**
 * Rough token count for mixed CJK/ASCII text: ASCII runs at ~4 chars/token, CJK at ~1 char/token.
 *
 * Sizing by raw `length` undercounted a Chinese block by up to 4x, which reordered the `big:` list and
 * the delegated listing — a 10k-char English block costs ~2.5k tokens while a 10k-char Chinese one
 * costs 6–10k. `approxTokens()` must stay identical, or the block sizes the model
 * picks stop matching the ones the survey action printed. Only display and ordering use this; every
 * threshold is a real token count from the provider.
 */
export function approxTokens(text) {
  if (typeof text !== 'string' || text.length === 0) return 0
  let ascii = 0
  let wide = 0
  // Codepoints, not UTF-16 units: a surrogate pair must count once, the way Python's `for ch in text`
  // does on the other side of this pair of functions.
  for (const ch of text) {
    if (ch.charCodeAt(0) < 128) ascii += 1
    else wide += 1
  }
  return ascii / 4 + wide
}

/**
 * Tokens an item costs in the request, not only in this file. `textOf` keeps text blocks only, so a
 * `bash` call's command line — the bulk of many items here — never reached `item.text` and every
 * estimate built from it undercounted the surface by roughly 1.4x. The mirror stays text-only; only
 * sizing adds the arguments back.
 * @param item - surface item.
 * @returns estimated tokens, tool-call arguments included.
 */
export function itemTokens(item) {
  if (item === null || typeof item !== 'object') return 0
  let total = approxTokens(item.text ?? '')
  for (const call of Array.isArray(item.toolCalls) ? item.toolCalls : []) {
    total += approxTokens(typeof call?.name === 'string' ? call.name : '')
    const args = call?.arguments
    total += approxTokens(typeof args === 'string' ? args : JSON.stringify(args ?? ''))
  }
  return total
}

/**
 * Size of one item for every number the model reads: the harness's per-node price for that seq when
 * the session has been measured (`ctx.tokenMeter.measure().nodes`), else `itemTokens`. Only
 * projection nodes (images, files) carry a routed price; text nodes may be the harness's own
 * heuristic, so the node total is anchored to `context` rather than summed.
 */
const tokensOf = item => (Number.isFinite(item?.tokens) ? item.tokens : itemTokens(item))

/** One item's price from `measurementNodes`, falling back to `tokensOf` for seqs the harness did not price. */
export function pricedToken(item, state) {
  const nodes = state?.measurementNodes
  const known = nodes instanceof Map ? nodes.get(item?.seq) : undefined
  return Number.isFinite(known) ? known : tokensOf(item)
}

/**
 * A copy of `items` with every measured price written into `.tokens`. Survey rendering and the file
 * mirror share it so `tok=`, `big:` and `usage.items` cannot drift from the meter's per-message prices.
 */
export function withPrices(items, state) {
  return items.map(item => {
    const tokens = pricedToken(item, state)
    return item?.tokens === tokens ? item : { ...item, tokens }
  })
}

/**
 * The harness's system/tools/message split for a session, or null when unavailable.
 *
 * `getProjections` wraps every projection in `{asOfSeq, values, meta}`; reading `read.contextBreakdown`
 * instead of `read.values.contextBreakdown` returns undefined on every step, which silently disables
 * the `fixed=` line. The unwrap lives here so the survey and the meter share it.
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

function grouped(number) {
  return Math.round(number).toLocaleString('en-US')
}

/**
 * Decide which triggers fire this step and what size a fold should aim at.
 *
 * The persona states the curation thresholds, but a rule stated once in the system prompt is lost
 * after enough turns: the model has to remember the rule *and* do the subtraction before it reacts.
 * Computing the verdict here makes the trigger a per-step signal at the end of the surface, which is
 * the only place attention reliably reaches.
 *
 * @param contextTokens - size of this request, in tokens.
 * @param baselineTokens - size measured at the last curation (or the first request); null before that.
 * @param curate - `{ contextTokens, sinceEdit, repeatSteps, aimRatio }`; 0 disables a trigger.
 * @param naggedAt - context size when the absolute threshold last fired; null when it never has.
 * @param naggedStep - meter-step count when the absolute threshold last fired.
 * @param step - current meter-step count, for the `repeatSteps` fallback.
 * @returns `{ reasons, atHit, aim }`: what the model must do, whether the absolute threshold fired, and the target size.
 */
export function curateReason(contextTokens, baselineTokens, curate, naggedAt = null, naggedStep = null, step = null) {
  const reasons = []
  const at = Number(curate?.contextTokens ?? 0)
  const since = Number(curate?.sinceEdit ?? 0)
  const repeat = Number(curate?.repeatSteps ?? 0)
  // The absolute threshold stays quiet after it fires until either the surface has grown by the same
  // gap the relative threshold asks for, or `repeatSteps` steps have passed. Growth-only silence turned
  // a single ignored nag into permanent silence: a surface that just stops growing never speaks again.
  // The step fallback keeps the nag alive without printing it on every single step.
  const gap = since > 0 ? since : Math.max(1, Math.round(at * 0.2))
  const grew = naggedAt === null || contextTokens - naggedAt >= gap
  const overdue = repeat > 0 && naggedStep !== null && step !== null && step - naggedStep >= repeat
  const atHit = at > 0 && contextTokens >= at && (grew || overdue)
  // The two reasons ask for different work, so the meter must not blur them: over budget means the
  // surface as a whole is too big, growth means the recent additions are the problem and evidence still
  // in use must survive the edit. When both fire, `aim` follows the absolute line (a fraction of the
  // surface), not the baseline: a surface that is over the line is over it whatever the growth says,
  // and the persona therefore no longer promises "growth only wins when both appear".
  if (atHit) reasons.push(`over budget: ${grouped(contextTokens)}`)
  if (since > 0 && baselineTokens !== null && contextTokens - baselineTokens >= since) {
    reasons.push(`growth only: ${signedShort(contextTokens - baselineTokens)}`)
  }
  // The target, not just the trigger. A model that only has to get under the line folds until the line
  // is behind it and stops — a 130k surface told ">= 100k" came back at 100k, which is the same problem
  // one step later. So the aim is a fraction of the *current* surface, not a fraction of the line: a
  // summary fold keeps what the model needs, and one deep fold costs one cache break where two shallow
  // ones cost two. It is still capped at half the line, so a surface barely over a low trigger is not
  // asked to reach a size it cannot. A growth-only firing aims at undoing the growth instead, because
  // there the evidence still in use is what must survive.
  const ratio = Number(curate?.aimRatio ?? 0)
  const raw = atHit
    ? Math.max(1, Math.min(Math.round(contextTokens * (ratio > 0 ? ratio : 0.5)), Math.round(at * 0.5)))
    : since > 0 && baselineTokens !== null
      ? Math.max(0, Math.round(baselineTokens))
      : null
  const aim = raw
  return { reasons, atHit, aim }
}

/**
 * How much of the surface an edit can still remove. The notice prints none of it: the size and the
 * block ranking live in the `fhcxt` survey action the persona makes the next step, so repeating them
 * here charged every curating step for a copy of a table one call away. What the meter keeps is the
 * gate (`counted`, so a surface with nothing to fold stays silent) and `toolTokens`, which sets the
 * baseline the growth trigger is measured against.
 * @param items - surface items, as written to the editable mirror.
 * @returns `{ counted, tokens, toolTokens }`, all zero when there is nothing to size.
 */
export function curateHints(items) {
  if (!Array.isArray(items) || items.length === 0) return { counted: 0, tokens: 0, toolTokens: 0 }
  let activeTokens = 0
  let counted = 0
  let toolTokens = 0
  for (const item of items) {
    // Counted the same way the survey action does: meter lines and already-folded spans are not part of
    // the surface that an edit can still shrink.
    if (isMeterItem(item)) continue
    if (item.replaces !== undefined && item.replaces !== null) continue
    counted += 1
    activeTokens += tokensOf(item)
    // Raw tool output is the only part of a grown surface an edit can still remove in bulk; user
    // questions and conclusions have to survive. Reporting how much of it arrived since the last edit
    // is what makes `growth only:` actionable before a survey reveals that most of the growth is not
    // foldable at all.
    if (item.role === 'tool') toolTokens += tokensOf(item)
  }
  // The per-role split, the biggest items and the block map stay in the survey table, which the
  // persona makes the next step anyway — repeating them here charged every curating step.
  return { counted, tokens: activeTokens, toolTokens }
}

/** Answers the mirror's own meter lines, which must not be counted or kept as evidence. */
/** What the plugin did about a reminder it issued, so the model never folds the same step twice. */
function delegatedNote(state) {
  const last = state.lastDelegation
  if (last !== null && last?.outcome === 'applied') return 'delegated: folded in the background, the rest is yours'
  if (last !== null && last?.outcome === 'failed') return 'delegated: the background fold failed, do it yourself'
  return 'delegated: the plugin folds this step itself'
}

/**
 * The notice line for this step: trigger + aim + fold shape, and/or the fresh status line; `null`
 * when there is nothing to say. Exported for tests: the meter is the only consumer of `curateHints`
 * and `curateReason` together.
 */
export function meterText(state, turn, step, options, reuse = false) {
  const meter = state.meter ?? { contextTokens: 0 }
  // A turn-local `step` restarts at 1 every turn, so the retry fallback counts meter lines instead.
  // One step may render the line twice (probe, then again after delegation); only the first rendering
  // advances the counter, or `curateRepeatSteps` would fire in half as many steps.
  if (!reuse) state.meterSteps = (state.meterSteps ?? 0) + 1
  const curate = {
    contextTokens: options.curateAtContext,
    sinceEdit: options.curateSinceEdit,
    repeatSteps: options.curateRepeatSteps,
    aimRatio: options.curateAimRatio
  }
  // The second rendering after a successful fold must judge the *new* size: reusing the probe's
  // verdict would print the reminder for a surface the fold just brought under the line, and the
  // model would spend a step folding again. The nag point stays where the probe put it, so the
  // recomputed verdict cannot re-arm the repeat-step timer.
  const refold = reuse && state.lastDelegation?.outcome === 'applied'
  const verdict =
    reuse && !refold
      ? (state.curateVerdict ?? { reasons: [], atHit: false })
      : meter.estimated === true
        ? { reasons: [], atHit: false }
        : curateReason(
            meter.contextTokens,
            state.baselineTokens,
            curate,
            state.curateNaggedAt,
            state.curateNaggedStep,
            state.meterSteps
          )
  // Decide once per step: the second rendering only refreshes attribution and status, and must not
  // rewrite the nag point from the probe that the delegation path discards.
  if (!reuse) {
    state.curateVerdict = verdict
    if (verdict.atHit) {
      state.curateNaggedAt = meter.contextTokens
      state.curateNaggedStep = state.meterSteps
    }
  }
  // Measured on every step, not only on a firing one: an edit leaves the baseline null, and the same
  // step's `write()` has already put the edited surface into `state.view`, so the zero point is adopted
  // here — right after the edit — and the next `tool +Nk` counts only what grew since.
  // The meter's own price per message, so every figure below is in the provider's unit rather than in
  // `approxTokens`'s. The items are rebuilt on every write, so annotating them is safe and cheap.
  if (Array.isArray(state.view)) state.view = withPrices(state.view, state)
  const hints = curateHints(state.view ?? [])
  if (hints.counted > 0 && state.toolTokensBaseline === null) state.toolTokensBaseline = hints.toolTokens
  // Silence is the common case: the thresholds are computed here and the identity of the context file
  // is only needed on the step that acts on it, so a step with nothing to say appends no notice at
  // all. The model reads this line as the only signal that curation is due.
  const lines = []
  if (verdict.reasons.length > 0) {
    const aim = verdict.aim === null || verdict.aim === undefined ? '' : `; aim: ${short(verdict.aim)}`
    // This message is a user turn, so it is written as one: an instruction to call a named tool is
    // obeyed, while a "reminder" or a status line is read as housekeeping and ignored. The mount site
    // supplies the prompt, so this is also the only place a profile without a context-management
    // section learns that `fhcxt` exists.
    const parts = ['Use fhcxt']
    parts.push(`${verdict.reasons.join('; ')}${aim}`)
    // One call, not one per fold: every apply commits and renumbers the table, so a second call in the
    // same step resolves its numbers against a table its own first call already shortened.
    parts.push('send every fold in one apply call')
    if (options.curateDelegation === true) parts.push(delegatedNote(state))
    if (hints.counted > 0) {
      // The fold shape is the only part of this line the survey cannot reproduce: it prints block
      // sizes but never the cache break, and cache is matched by prefix, so a fold that stops short
      // re-sends everything below it. The surface size and the block ranking used to sit here too and
      // only repeated the survey table the model is about to read.
      const shape = tailHint(state.view ?? [])
      if (shape.length > 0) parts.push(shape)
    }
    lines.push(parts.join(' | '))
  }
  // A refusal the model has already read is not worth a notice per step: the model that keeps
  // resending the same bad edit is repeating its own attempt, and a line that never changes reads as
  // housekeeping. `write()` clears `lastRefusal`, so a refusal after a real change is announced again.
  if (state.status !== null && state.statusFresh) {
    const refusal = REFUSAL_STATUS.test(state.status)
    if (!refusal || state.status !== state.lastRefusal) {
      lines.push(`fhcxt status: ${state.status}`)
      if (refusal) state.lastRefusal = state.status
    }
  }
  return lines.length === 0 ? null : lines.join('\n')
}

/**
 * Register the editable-context mirror and the meter for every agent in this composition.
 * @param ctx - preset-scoped plugin context; listeners are disposed with it.
 * @param config - file placement and meter options.
 */
export function apply(ctx, config = {}) {
  const options = { ...DEFAULTS, ...config }
  const states = new WeakMap()

  const warn = message => {
    try {
      ctx.logger?.('freehand')?.warn?.(message)
    } catch {
      // A composition without a logger: the console keeps the diagnostic visible.
    }
    console.warn(`freehand: ${message}`)
  }

  // Diagnostics stay silent unless asked for. The host logger is preferred so the lines land in the
  // session log; a composition without one falls back to the console, as `warn` does. `info` is the
  // fallback sink because not every logger exposes `debug`.
  const debugOn = options.debug === true
  const debug = message => {
    if (!debugOn) return
    try {
      const logger = ctx.logger?.('freehand')
      const sink = typeof logger?.debug === 'function' ? logger.debug : logger?.info
      if (typeof sink === 'function') {
        sink.call(logger, message)
        return
      }
    } catch {
      // Fall through to the console.
    }
    console.debug(`freehand: ${message}`)
  }
  // A token count that is not a finite number would turn the trigger off in silence (`NaN > 0` is
  // false) — the exact failure this config exists to prevent. Refuse it and say so once.
  for (const key of ['curateAtContext', 'curateSinceEdit', 'curateRepeatSteps']) {
    const raw = options[key]
    const value = Number(raw)
    if (Number.isFinite(value) && value >= 0) {
      options[key] = Math.floor(value)
      continue
    }
    warn(`${key} must be a non-negative number; got ${JSON.stringify(raw)}, so that trigger is disabled`)
    options[key] = 0
  }
  if (!Number.isInteger(options.recallMaxChars) || options.recallMaxChars < 0) {
    warn(
      `recallMaxChars must be a non-negative integer; got ${JSON.stringify(options.recallMaxChars)}, using ${DEFAULTS.recallMaxChars}`
    )
    options.recallMaxChars = DEFAULTS.recallMaxChars
  }

  /**
   * Read a service without requiring this composition to provide it. `ctx.get` is the only safe
   * reader: a direct `ctx[name]` access throws `cannot get property "…" without inject` when the
   * service is not up yet, which used to abort the whole plugin at mount.
   */
  const serviceOf = serviceName => {
    try {
      const service = ctx.get(serviceName)
      return service === undefined ? null : service
    } catch {
      return null
    }
  }

  /**
   * Run one curation on the plugin's own initiative: ask the auxiliary model which ranges to fold,
   * validate the answer with the same rules a hand-written file obeys, and commit it through
   * `adopt()`. A rejection never blocks the context file — the step's notice simply says why — because
   * the file the model sees is still the one it wrote.
   */
  const curateDelegate = async (session, state) => {
    // Reset before asking: the meter reads this field twice per step (before and after the fold), so a
    // stale outcome from an earlier step must never be mistaken for this one's.
    state.lastDelegation = null
    const llm = serviceOf('llm')
    if (llm === null || typeof llm.stream !== 'function')
      return { rejected: 'this composition provides no llm service' }
    if (
      typeof options.curateDelegationProvider !== 'string' ||
      options.curateDelegationProvider.length === 0 ||
      typeof options.curateDelegationModel !== 'string' ||
      options.curateDelegationModel.length === 0
    ) {
      return { rejected: 'curateDelegationProvider and curateDelegationModel are not configured' }
    }
    // Build fresh, never reuse `state.view`: that field is the snapshot taken when the mirror was last
    // written, and the surface grows between writes (tool results this step, the previous reply). A
    // plan whose block numbers were resolved against a stale view names a different span once
    // `adopt()` rebuilds the view, which is how a fold came back as "covers the tool result but not the
    // assistant that called it".
    const view = buildItems(session, options.maxItemChars)
    if (view.length === 0) return { rejected: 'the context is empty' }
    // One block table for the listing and for the parse: the model answers in the numbers it read, and
    // resolving them against a differently numbered table is how a plan folds the wrong span.
    const ranges = blockRanges(view)
    const prompt = curationPrompt(view, options, ranges)
    debug(
      `delegate: ${view.length} items in ${ranges.length} blocks, prompt ${prompt.length} chars, ${options.curateDelegationProvider}/${options.curateDelegationModel}`
    )
    const startedAt = Date.now()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), options.curateDelegationTimeoutMs)
    let reply = ''
    try {
      for await (const chunk of llm.stream({
        provider: options.curateDelegationProvider,
        model: options.curateDelegationModel,
        purpose: CURATE_PURPOSE,
        sessionId: session.id,
        maxTokens: options.curateDelegationMaxTokens,
        temperature: 0,
        signal: controller.signal,
        messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }]
      })) {
        if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') reply += chunk.text
      }
    } catch (error) {
      // The controller is aborted only by the timeout above, so `aborted` names the timeout exactly:
      // "the auxiliary call failed (This operation was aborted)" does not say whether the plan was
      // slow or the route was broken, and the two need different fixes.
      const why = controller.signal.aborted
        ? `timed out after ${options.curateDelegationTimeoutMs}ms`
        : `${error?.message ?? error}`
      debug(`delegate: call failed after ${Date.now() - startedAt}ms — ${why}`)
      return { rejected: `the auxiliary call failed (${why})` }
    } finally {
      clearTimeout(timer)
    }
    debug(`delegate: reply ${reply.length} chars in ${Date.now() - startedAt}ms`)
    const plan = parseCurationPlan(reply, view, ranges)
    // A refused plan is only diagnosable with the ranges the model actually proposed, and an applied
    // one with the block numbers it chose: `foldRanges` prints seq endpoints, which no one can check
    // against the survey table without re-reading the file.
    debug(
      plan.reject === undefined
        ? `delegate: ${plan.folds.length} fold(s) ${foldBlocks(plan.folds)}; summaries ${plan.folds.map(fold => `${fold.summary.length}c`).join('/')}`
        : `delegate: unusable — ${plan.reject}; reply ${JSON.stringify(reply.slice(0, 600))}`
    )
    if (plan.reject !== undefined) return { rejected: plan.reject }
    if (plan.folds.length === 0) return { rejected: 'the auxiliary model found nothing to fold' }
    const applied = await adopt(
      session,
      state,
      JSON.stringify({ items: foldsToItems(view, plan.folds) }),
      'delegated',
      plan.folds
    )
    // `adopt` only omits `ok` when it refused the plan. Returning `{ status }` unconditionally made a
    // refused plan look applied: `lastDelegation` stayed null, the meter took its `reuse` branch, and
    // the notice claimed `the plugin folds this step itself` for a fold that never happened.
    if (applied === undefined || applied.ok !== true) {
      return { rejected: applied === undefined ? 'the plan was refused' : applied.rejected }
    }
    return { status: state.status }
  }

  // The auxiliary call carries this header so a gateway can route it away from the conversation's own
  // model. Writing it here, per request and after `next()`, keeps the conversation's requests unmarked
  // and survives other listeners on the same waterfall.
  ctx.on('llm-pi-ai/request-headers', (request, headers, next) => {
    const result = next()
    if (request?.purpose !== CURATE_PURPOSE) return result
    if (result === undefined || result === null || typeof result.set !== 'function') return result
    const header = options.curateDelegationHeader
    const value = options.curateDelegationAgentId
    if (typeof header !== 'string' || header.length === 0) return result
    if (typeof value !== 'string' || !/^[\x21-\x7E]{1,128}$/.test(value)) {
      warn('curateDelegationAgentId must be 1-128 printable ASCII characters; the auxiliary call stays unmarked')
      return result
    }
    result.set(header, value)
    return result
  })

  const stateFor = agent => {
    const session = agent.session
    const known = states.get(session)
    if (known !== undefined) return known
    const directories = serviceOf('workingDirectory')
    let cwd = process.cwd()
    if (directories !== null) {
      try {
        cwd = directories.get(session)
      } catch {
        cwd = process.cwd()
      }
    }
    const state = {
      path: resolveContextPath(cwd, options.file, session.id, options.sessionScoped),
      workspace: cwd,
      tokenMeter: serviceOf('tokenMeter'),
      sessionProjections: serviceOf('sessionProjections'),
      // Per-seq prices and the system/tools split from the harness projections; null until measured.
      measurementNodes: null,
      breakdown: null,
      view: null,
      written: null,
      blocked: null,
      scannedSeq: Number(session.seq),
      // Provider-reported size of the most recent request: inputTokens + cacheReadTokens +
      // cacheWriteTokens (the three counts are disjoint). Used for the meter's `context` figure;
      // density heuristics undercount CJK/path/JSON-heavy surfaces by 1.5x or more.
      lastStepInput: 0,
      edits: 0,
      lastEdit: null,
      // Tool-output tokens (approx) as of the last edit; `curateHints` turns the delta into the foldable part of
      // a `growth only:` trigger. Null means "adopt the next measurement as the baseline".
      toolTokensBaseline: null,
      baselineTokens: null,
      // Set after a successful edit: the next `lastStepInput` still describes the request made
      // before the edit, so the baseline must skip that report once instead of adopting a pre-edit size.
      baselineStale: false,
      // Context size and meter step at which the absolute curation threshold last fired; the step keeps
      // an ignored nag alive through `curateRepeatSteps`.
      curateNaggedAt: null,
      curateNaggedStep: null,
      meterSteps: 0,
      // Verdict of this step's first rendering, reused when delegation forces a second one.
      curateVerdict: null,
      status: null,
      // One line of attribution is enough: the surface only changes shape under the model the first
      // time, and afterwards the `replaces` items in the file already say what was folded.
      delegationAnnounced: false,
      lastDelegation: null,
      statusFresh: false,
      lastRefusal: null,
      // Set by a committed `apply`: the table it resolved against no longer exists, so the next `apply`
      // must wait for a `survey` (which clears this) instead of folding whatever moved into those numbers.
      foldedTable: false,
      meter: null,
      // Fold index read from the session log for `recall`; keyed by the log length it was built at.
      recallIndex: null
    }
    states.set(session, state)
    return state
  }

  const estimate = (session, state, items = state.view ?? []) => {
    const heuristic = Math.ceil(items.reduce((total, item) => total + (item.text?.length ?? 0), 0) / 3.6)
    if (state.tokenMeter === null) return { contextTokens: heuristic }
    try {
      const measurement = state.tokenMeter.measure(session)
      const contextTokens = measurement.surfaceTokens || measurement.totalTokens || heuristic
      // Per-message prices from the harness. Projection nodes (images, files) carry their routed
      // cost; text nodes may be heuristics, so the total is anchored to `context`, not summed.
      const nodes = new Map()
      for (const node of Array.isArray(measurement.nodes) ? measurement.nodes : []) {
        if (Number.isFinite(node?.tokens)) nodes.set(node.seq, node.tokens)
      }
      state.measurementNodes = nodes.size > 0 ? nodes : null
      state.breakdown = contextBreakdown(session, state.sessionProjections)
      let contextWindow
      try {
        contextWindow = state.tokenMeter.contextPressure(session).contextWindow
      } catch {
        contextWindow = undefined
      }
      return {
        contextTokens,
        ...(contextWindow === undefined || contextWindow === 0 ? {} : { contextWindow })
      }
    } catch {
      return { contextTokens: heuristic }
    }
  }

  // The figure the model sees: the provider-reported input of the previous request (the next one
  // carries that plus whatever was appended since). Falls back to `estimate` on the first request,
  // when no usage has been reported yet.
  const measure = (session, state) => {
    const estimated = estimate(session, state)
    return state.lastStepInput > 0 ? { ...estimated, contextTokens: state.lastStepInput } : estimated
  }

  // `usage` is the provider's count for the request that carried *these* items. It must be null when
  // the items were just edited: the last usage describes the pre-edit surface, and pairing it with the
  // folded items would report a `fixed` overhead that is really the folded amount.
  const write = (state, items, status, usage = null) => {
    debug(`write: ${items.length} items, ${status === null ? 'no status line' : 'status line'}`)
    // `usage` is the provider's own count for the last request: it covers the system prompt, the tool
    // definitions and the injected skill/AGENTS text that `items` cannot see. Without it the file (and
    // every number the survey action prints from it) describes only the foldable half of the context, and the
    // model reads a 7.5k surface as a 14.5k request. Host-written, never edited by the model.
    const document = {
      file: 'This file is your context: the messages the model will be sent, in order, with durable ids. You may rewrite it however you like.',
      how_to_edit: HOW_TO_EDIT,
      status,
      usage:
        usage === null || usage <= 0
          ? null
          : {
              request: usage,
              items: Math.round(items.reduce((total, item) => total + pricedToken(item, state), 0))
            },
      items
    }
    const json = `${JSON.stringify(document, null, 1)}\n`
    mkdirSync(dirname(state.path), { recursive: true })
    const temporary = `${state.path}.tmp`
    writeFileSync(temporary, json, 'utf8')
    renameSync(temporary, state.path)
    state.written = json
    state.blocked = null
    state.view = items
    state.status = status
    state.lastRefusal = null
  }

  /** Block numbers (`#a-#b`) of the spans a plan folded, for debug logs and `lastDelegation`. */
  const foldBlocks = folds => {
    if (!Array.isArray(folds) || folds.length === 0) return 'no ranges'
    const shown = folds.slice(0, 6).map(fold => `#${fold.fromBlock}-#${fold.toBlock}`)
    const extra = folds.length - shown.length
    return `${shown.join(', ')}${extra > 0 ? `, +${extra} more` : ''}`
  }

  /** `121-133, 314-318` for a delegated plan, capped so a long plan still fits one meter line. */
  const foldRanges = folds => {
    if (!Array.isArray(folds) || folds.length === 0) return 'no ranges'
    const shown = folds.slice(0, 6).map(fold => `${fold.from}-${fold.to}`)
    const extra = folds.length - shown.length
    return `${shown.join(', ')}${extra > 0 ? `, +${extra} more` : ''}`
  }

  /**
   * Commit a plan. `origin` is `'file'` when the model wrote the file and `'delegated'` when the plugin
   * generated the plan itself: a delegated plan the rules refuse must not set `state.blocked`, because
   * that flag is what suppresses the model's own file edits until someone overwrites the file — the
   * model never wrote this one. A delegated plan is also indexed against the surface it was built from
   * (`knownSeqs` from that view) rather than against the version the model last read, which it has not.
   */
  const adopt = async (session, state, raw, origin = 'file', folds = null) => {
    const delegated = origin === 'delegated'
    // A refusal returns a value: the delegated caller must be able to tell a rejected plan from an
    // applied one, and an omitted return reads as success.
    const refuse = reason => {
      debug(`adopt(${origin}): refused — ${reason}`)
      if (!delegated) state.blocked = raw
      state.status = delegated
        ? `curate delegation rejected the plan: ${reason}`
        : origin === 'tool'
          ? `context edit not applied: ${reason}`
          : `context edit not applied: ${reason}. Your file is untouched; fix it and it applies on the next turn`
      state.statusFresh = true
      return { ok: false, rejected: reason }
    }
    let document
    try {
      document = JSON.parse(raw)
    } catch (error) {
      return refuse(`the file is not valid JSON (${error.message})`)
    }
    // Index against the surface as it is now, but only accept ids from the version the model read:
    // replay needs the current order, and a guessed id must never be applied.
    const view = buildItems(session, options.maxItemChars)
    // A tool call reads the same surface it just listed, so every seq in `view` is fair game; only a
    // file edit is restricted to the ids the model last saw written.
    const knownSeqs =
      delegated || origin === 'tool'
        ? new Set(view.map(item => item.seq))
        : new Set((state.view ?? []).map(item => item.seq))
    const plan = planEdits(view, document, knownSeqs, options, state.workspace)
    if (plan.reject !== undefined) {
      return refuse(plan.reject)
    }
    // The provider-reported input of the request that carried the pre-edit surface: the estimate
    // undercounts CJK conversation surfaces by ~40%, which made every `before -> after` pair look
    // smaller than the window it actually occupied.
    const before = state.lastStepInput > 0 ? state.lastStepInput : estimate(session, state).contextTokens
    let committed
    try {
      committed = commitPlan(session, plan)
    } catch (error) {
      return refuse(`the session refused a replacement (${error.message})`)
    }
    if (committed === 0) {
      debug(`adopt(${origin}): no change applied, ${plan.notes.length} note(s)`)
      if (plan.notes.length > 0) {
        state.status = `no context changes applied. Notes: ${plan.notes.join('; ')}.`
        state.statusFresh = true
      }
      write(state, buildItems(session, options.maxItemChars), state.status, state.lastStepInput)
      return { ok: false, rejected: plan.notes.length > 0 ? plan.notes.join('; ') : 'the plan changed nothing' }
    }
    const items = buildItems(session, options.maxItemChars)
    state.edits += 1
    // A delegated edit rewrites the surface before the model sends this step, so the first one is
    // announced by name and ranges — otherwise its own context looks corrupted. Later folds stay
    // silent: the `replaces` items already record what was folded, and a notice per fold would charge
    // every curating step for something the model never has to act on.
    const announce = delegated && state.delegationAnnounced !== true
    // The edited surface has not been sent yet, so its real size is not knowable here and the estimate
    // would repeat the 40% undercount this figure exists to remove. Leave `after` pending: the first
    // usage report that describes the edited surface fills it in (see the pre-step hook).
    state.lastEdit = { before, after: null, changes: committed, notes: plan.notes.slice(), origin, folds, announce }
    state.toolTokensBaseline = null
    // The recorded usage describes the request made *before* this edit, so it no longer matches the
    // surface. It is cleared here, but the same step's `scanUsage()` puts that pre-edit size back into
    // `lastStepInput`, which is why the baseline is not rebuilt from the next report unless
    // `baselineStale` tells it to skip that one.
    state.lastStepInput = 0
    state.baselineTokens = null
    state.baselineStale = true
    // `curateNaggedAt` is deliberately NOT cleared: an edit that leaves the surface above the
    // absolute threshold must not bring the nag back on the very next step. The relative threshold
    // re-arms by itself through `baselineTokens`.
    const notes = plan.notes.length > 0 ? ` Notes: ${plan.notes.join('; ')}.` : ''
    if (delegated) {
      state.delegationAnnounced = true
      state.lastDelegation = { outcome: 'applied', folds: Array.isArray(folds) ? folds : [] }
    }
    debug(
      `adopt(${origin}): ${committed} change(s), before ${before}, ${plan.notes.length} note(s)${delegated ? `, folds ${foldBlocks(folds)}` : ''}`
    )
    state.status = delegated
      ? announce
        ? `curate delegation applied: ${committed} change${committed === 1 ? '' : 's'} folded into ${foldRanges(folds)}${notes}${cacheTailNote(view, folds)}`
        : null
      : `context edit applied: ${committed} change${committed === 1 ? '' : 's'}${notes}${origin === 'tool' && Array.isArray(folds) ? cacheTailNote(view, folds) : ''}`
    // Fresh means this step's meter carries the attribution. The size line still arrives later.
    state.statusFresh = delegated && announce
    // No usage: `items` is the post-edit surface, the last usage measured the pre-edit one. The
    // measurement step below writes the pair once it exists.
    write(state, items, state.status)
    return { ok: true }
  }

  // The `fhcxt` tool is the only way the model edits its context now: `survey` prints the block table,
  // `apply` commits the replacement immediately. Register once; `agent/created` retries in case the
  // tools service was not up yet when the plugin mounted.
  let fhcxtRegistered = false
  const registerFhcxt = () => {
    if (fhcxtRegistered) return
    const tools = serviceOf('tools')
    if (tools === null) return
    try {
      tools.register(createFhcxtTool({ stateFor, adopt, options }))
      fhcxtRegistered = true
    } catch (error) {
      warn(`fhcxt tool not registered: ${error.message}`)
    }
  }
  registerFhcxt()
  ctx.on('agent/created', registerFhcxt)

  ctx.on(
    'agent/pre-step',
    async (payload, next) => {
      const { agent, turn, step } = payload
      const session = agent.session
      // The tools service may come up after this plugin mounted (or after a reload): the first step
      // of an existing agent is another chance to register, and the attempt is idempotent.
      registerFhcxt()
      const state = stateFor(agent)

      // The model may have edited the file during its last tool call: adopt it before this request.
      let raw = null
      try {
        raw = readFileSync(state.path, 'utf8')
      } catch {
        raw = null
      }
      // Adopt only a file this session wrote: a workspace can hold more than one session, and another
      // session's file must not be read as an edit of this one's context.
      if (state.written !== null && raw !== null && raw !== state.written && raw !== state.blocked) {
        await adopt(session, state, raw)
      }

      // Re-mirror the surface, but never over an edit we could not apply.
      const pristine = state.written === null || raw === null || raw === state.written
      if (pristine) {
        const items = buildItems(session, options.maxItemChars)
        if (state.written === null || JSON.stringify(items) !== JSON.stringify(state.view)) {
          write(state, items, state.status, state.lastStepInput)
        }
      }

      const decision = await next()
      if (decision.kind === 'reject' || options.meter === false) return decision

      scanUsage(session, state)
      state.meter = measure(session, state)
      // The first pre-step runs before the loop commits its system prompt and the question, so the
      // surface is empty there: the admitted messages are the only thing to count.
      const pendingChars = (decision.messages ?? []).reduce(
        (total, message) =>
          total +
          (Array.isArray(message.content) ? message.content : []).reduce(
            (chars, block) => chars + (block.type === 'text' ? block.text.length : 0),
            0
          ),
        0
      )
      if (pendingChars > 0) {
        state.meter = {
          ...state.meter,
          contextTokens: state.meter.contextTokens + Math.ceil(pendingChars / 3.6),
          ...(state.meter.contextTokens === 0 ? { estimated: true } : {})
        }
      }
      if (state.baselineTokens === null && state.lastStepInput > 0) {
        // The first report after an edit still counts the request made *before* it. Adopting that size
        // would print a negative `since last edit` and would make `curateSinceEdit` climb back through
        // the whole compressed amount before it can fire. Skip it; the next report is the edited surface.
        if (state.baselineStale) {
          state.baselineStale = false
        } else {
          state.baselineTokens = state.meter.contextTokens
          // This report is the first one that measures the edited surface, so it is where the pending
          // `after` becomes a real number and the status line can finally state both ends.
          const edit = state.lastEdit
          if (edit !== null && edit.after === null) {
            state.lastEdit = { ...edit, after: state.lastStepInput }
            const notes = edit.notes.length > 0 ? ` Notes: ${edit.notes.join('; ')}.` : ''
            if (edit.origin === 'delegated' && edit.announce !== true) {
              // Silent fold: the size line would re-announce an edit the model was deliberately not told
              // about, and the file already carries the folded items.
              state.lastEdit = { ...edit, after: state.lastStepInput }
            } else {
              const verb =
                edit.origin === 'delegated'
                  ? `curate delegation applied: ${edit.changes} change${edit.changes === 1 ? '' : 's'} folded into ${foldRanges(edit.folds)}`
                  : `context edit applied: ${edit.changes} change${edit.changes === 1 ? '' : 's'}`
              state.status = `${verb}, ${grouped(edit.before)} -> ${grouped(state.lastStepInput)} context tokens.${notes}`
              state.statusFresh = true
            }
            // The edit wrote a placeholder status; keep the file and the meter from disagreeing. Build
            // fresh: writing the stale `state.view` back would make the file lag the surface, and the
            // next delegated plan would resolve its block numbers against that stale listing.
            write(state, buildItems(session, options.maxItemChars), state.status, state.lastStepInput)
          }
        }
      }
      let text = meterText(state, turn, step, options)
      if (debugOn) {
        const reasons = state.curateVerdict?.reasons ?? []
        debug(
          `meter: ${state.meter?.contextTokens ?? '?'} tokens, ${reasons.length > 0 ? `trigger ${reasons.join('; ')}` : 'no trigger'}`
        )
      }
      // The meter asked for curation: do it here instead of asking the model to edit the file. The
      // request this step is about to send still carries the pre-edit surface, so the notice reports
      // what happened rather than pretending the step already saw the shorter context.
      if (options.curateDelegation === true && text !== null && text.startsWith('Use fhcxt')) {
        const delegated = await curateDelegate(session, state)
        debug(
          delegated.rejected !== undefined
            ? `delegate: not applied — ${delegated.rejected}`
            : `delegate: applied — ${delegated.status}`
        )
        if (delegated.rejected !== undefined) {
          state.lastDelegation = { outcome: 'failed', reason: delegated.rejected }
          state.status = `curate delegation did not apply: ${delegated.rejected}`
          state.statusFresh = true
        } else {
          state.meter = measure(session, state)
          // What the status line cannot carry: the plan was accepted, so the notice reads
          // `delegated: folded in the background, the rest is yours` either way — but whether the fold
          // left the surface under the thresholds decides if the model still has to fold, and is the
          // number a threshold tune is judged by.
          const after = state.meter?.contextTokens ?? 0
          debug(
            `delegate: applied — ${delegated.status ?? 'no status line'}; after fold ${after > 0 ? `${short(after)} tokens` : 'size unknown'} (absolute ${short(options.curateAtContext)}, growth ${short(options.curateSinceEdit)})${after > 0 && after > options.curateAtContext ? ', still over the absolute line' : ''}`
          )
        }
        text = meterText(state, turn, step, options, true)
      }
      state.statusFresh = false
      // Silence is the common case: only a step that must curate, or a status, produces a notice.
      if (text === null) return decision
      const message = {
        id: randomUUID(),
        role: 'user',
        content: [{ type: 'text', text }],
        source: { kind: 'fhcxt-reminder', form: 'notice', summary: `fhcxt reminder, turn ${turn} step ${step}` }
      }
      // Step 1 of a turn: the message being answered is not on the surface yet, so the meter rides with
      // the admitted messages and lands after it. Later steps: the tool results are already committed,
      // so appending keeps the meter last.
      if (step === 1 && decision.messages.length > 0) return { ...decision, messages: [...decision.messages, message] }
      session.append('user/message', message, { surfaceOp: 'append' })
      return decision
    },
    { prepend: true }
  )
}

/** Human/agent-facing description: the two actions share one tool, so each section names its own. */
const FHCXT_DESCRIPTION = [
  'Called for by the `fhcxt reminder` notice: fold the blocks you have concluded.',
  'survey prints the block table: `#n firstSeq-lastSeq tok preview`, ` meter` = re-injected meter line.',
  'apply folds block runs into notes, committed immediately: `from`/`to` inclusive, non-overlapping, never a meter block; `summary` = `open:` (optional) + `next:` + conclusion. Refusal: `context edit not applied: <reason>`.',
  'Send every fold in one `apply` call: the runs are validated and committed together, and a second call would resolve its block numbers against the table the first one already shortened.',
  'Every concluded block belongs in a summary, whatever the cache break costs: an unfolded block stays in the request forever.'
].join('\n')

/**
 * The `fhcxt` tool: one action reads the block table, the other applies a batch of folds. Both run in
 * the plugin (no shell, no script), and `apply` commits the surface replacement immediately instead of
 * waiting for the next pre-step to adopt a file.
 *
 * @param deps - `stateFor(agent)`, `adopt(session, state, raw, origin, folds)`, and the plugin options.
 * @returns A registry-ready tool definition (plain object: `@deepseek-ai/dsh-tools` does not resolve
 * from this package, so `defineTool` is unavailable here).
 */
export function createFhcxtTool({ stateFor, adopt, options }) {
  return {
    name: 'fhcxt',
    description: FHCXT_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['survey', 'apply', 'recall'], description: 'survey | apply | recall' },
        fold: { type: 'integer', description: 'recall: a fold event seq, as the listing prints it' },
        seq: { type: 'integer', description: 'recall: one original item, by its seq' },
        maxChars: { type: 'integer', description: 'recall: output cap in characters, 0 = uncapped' },
        folds: {
          type: 'array',
          description: 'apply: every fold in one call; runs in order; inclusive, non-overlapping, no meter block',
          items: {
            type: 'object',
            properties: {
              from: { type: 'integer', description: 'first block' },
              to: { type: 'integer', description: 'last block' },
              summary: { type: 'string', description: 'open: / next: / conclusion' }
            },
            required: ['from', 'to', 'summary'],
            additionalProperties: false
          }
        }
      },
      required: ['action'],
      additionalProperties: false
    },
    isConcurrencySafe: args => args.action === 'survey',
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(_args, value) {
        return [{ type: 'text', text: String(value.rendered ?? '') }]
      }
    },
    async execute(args, exec) {
      const agent = exec.agent
      if (!agent) throw new Error('fhcxt requires a live calling agent')
      const session = agent.session
      const state = stateFor(agent)

      // A misspelled action used to fall through into the apply branch and fold whatever `folds`
      // carried, so a typo silently rewrote the history the caller was only trying to inspect.
      if (args.action !== 'survey' && args.action !== 'apply' && args.action !== 'recall') {
        return {
          action: 'invalid',
          ok: false,
          rendered: `context edit not applied: unknown action ${JSON.stringify(args.action)}; use "survey", "apply" or "recall"`
        }
      }
      if (args.action === 'recall') {
        // The originals a fold replaced, read from the session log. The log keeps every event, so
        // nothing is archived beside the context file and undo costs a read, not a re-run.
        if (args.maxChars !== undefined && (!Number.isInteger(args.maxChars) || args.maxChars < 0)) {
          return {
            action: 'recall',
            ok: false,
            rendered: `recall refused: maxChars must be a non-negative integer, got ${JSON.stringify(args.maxChars)}`
          }
        }
        const maxChars =
          args.maxChars === undefined
            ? Number.isInteger(options.recallMaxChars) && options.recallMaxChars >= 0
              ? options.recallMaxChars
              : DEFAULTS.recallMaxChars
            : args.maxChars
        const wantSeq = Number.isInteger(args.seq) ? args.seq : null
        const wantFold = Number.isInteger(args.fold) ? args.fold : null
        if (wantSeq !== null && wantFold !== null) {
          return { action: 'recall', ok: false, rendered: 'recall refused: pass {seq} or {fold}, not both' }
        }
        const index = await foldIndex(session, state)
        const { folds } = index
        if (folds.length === 0) {
          return { action: 'recall', ok: false, rendered: 'no folds in this session yet; nothing to recall' }
        }
        const eventBySeq = new Map(index.events.map(event => [Number(event.seq), event]))
        const itemsOf = seqs =>
          seqs
            .map(seq => {
              const event = eventBySeq.get(seq)
              if (event === undefined) return null
              return itemOf(event, value => session.deriveEventMessage(value), 0, seq)
            })
            .filter(item => item !== null)
        const foldLine = fold => {
          const tokens = itemsOf(fold.sourceEventSeqs).reduce((total, item) => total + pricedToken(item, state), 0)
          const span = fold.startSeq === fold.endSeq ? `${fold.startSeq}` : `${fold.startSeq}-${fold.endSeq}`
          const count = fold.sourceEventSeqs.length
          return `fold ${fold.seq}: seqs ${span} (${count} item${count === 1 ? '' : 's'}, ${short(tokens)} tok)`
        }
        const list = () => `folds (newest first):\n${[...folds].reverse().map(foldLine).join('\n')}`
        if (wantSeq === null && wantFold === null) {
          return {
            action: 'recall',
            ok: true,
            rendered: `${list()}\nAsk with {fold} for every original item of one fold, or {seq} for one item's full text.`
          }
        }
        if (wantSeq !== null) {
          const owner = folds.find(fold => fold.sourceEventSeqs.includes(wantSeq))
          if (owner === undefined) {
            return {
              action: 'recall',
              ok: false,
              rendered: `seq ${wantSeq} is not in any folded span\n${list()}`
            }
          }
          const item = itemsOf([wantSeq])[0]
          if (item === undefined) {
            return {
              action: 'recall',
              ok: false,
              rendered: `seq ${wantSeq} carries no model message (system/developer or not a message)`
            }
          }
          return { action: 'recall', ok: true, rendered: clipRecall(renderRecallItem(item), maxChars) }
        }
        const fold = folds.find(entry => entry.seq === wantFold)
        if (fold === undefined) {
          return { action: 'recall', ok: false, rendered: `no fold with event seq ${wantFold}\n${list()}` }
        }
        const items = itemsOf(fold.sourceEventSeqs)
        if (items.length === 0) {
          return { action: 'recall', ok: false, rendered: `fold ${fold.seq} has no model messages to recall` }
        }
        return {
          action: 'recall',
          ok: true,
          rendered: clipRecall(items.map(renderRecallItem).join('\n\n'), maxChars)
        }
      }
      if (args.action === 'survey') {
        const note =
          Array.isArray(args.folds) && args.folds.length > 0 ? '\nNote: survey is read-only; folds are ignored.' : ''
        // The table printed here is the one the next `apply` may resolve against: reading it is what
        // clears the staleness a fold left behind.
        state.foldedTable = false
        return { action: 'survey', rendered: renderSurvey(session, state, options) + note }
      }

      const view = buildItems(session, options.maxItemChars)
      const ranges = blockRanges(view)
      // The numbers in a refusal are what the model has to act on, and a refusal is the one reply it
      // cannot afford to answer with another survey: the survey call is itself two new blocks, so the
      // table it printed is already stale by the time the retry resolves. Naming the table's size here
      // lets the retry fix its endpoints without spending the round trip.
      const meters = ranges.filter(range => range.meter).length
      const table = `${ranges.length} blocks, ${meters} of them meter lines`
      // A fold replaces a run of blocks with one note, so every block below it moves up. The numbers a
      // second call carries were resolved against the table the first call already shortened, and
      // `foldsToItems` would fold whatever now sits at those numbers while the reply still said
      // `applied:` — the evidence the model meant to keep, silently gone. Refuse until it re-reads the
      // table, and say what the batching would have cost instead.
      if (state.foldedTable === true) {
        return {
          action: 'apply',
          ok: false,
          rendered: `context edit not applied: the previous apply renumbered this table (it now has ${table}), so these block numbers point at other blocks; run fhcxt survey and send every fold in one apply call`
        }
      }
      const folds = []
      for (const entry of args.folds ?? []) {
        const from = entry.from
        const to = entry.to
        const summary = typeof entry.summary === 'string' ? entry.summary.trim() : ''
        if (!Number.isInteger(from) || !Number.isInteger(to)) {
          return {
            action: 'apply',
            ok: false,
            rendered: `context edit not applied: folds need integer block numbers, got ${JSON.stringify(from)}-${JSON.stringify(to)}`
          }
        }
        if (from < 1 || to > ranges.length || from > to) {
          return {
            action: 'apply',
            ok: false,
            rendered: `context edit not applied: fold #${from}-#${to} is outside the block table (1..${ranges.length}) or backwards — the table now has ${table}`
          }
        }
        // A meter line is re-injected every step, so folding it saves nothing and the next step puts an
        // identical block back. Allowing it as an endpoint made a fold look successful while the tokens
        // stayed, and the retry then resolved its numbers against a table that had grown.
        const meterAt = [from, to].find(block => ranges[block - 1].meter === true)
        if (meterAt !== undefined) {
          return {
            action: 'apply',
            ok: false,
            rendered: `context edit not applied: #${meterAt} is a meter line, re-injected every step and not foldable; pick the block before or after it — the table now has ${table}`
          }
        }
        if (summary.length === 0) {
          return {
            action: 'apply',
            ok: false,
            rendered: `context edit not applied: fold #${from}-#${to} has an empty summary`
          }
        }
        const start = ranges[from - 1].start
        const end = ranges[to - 1].end
        folds.push({ start, end, fromBlock: from, toBlock: to, from: view[start].seq, to: view[end].seq, summary })
      }
      // `foldsToItems` keys runs by their first surface index, so two runs that overlap silently drop the
      // later one while the reply still says `applied:` — the model then believes it folded both, and the
      // evidence it thought was summarized is still in the surface. Refuse instead.
      const ordered = [...folds].sort((left, right) => left.start - right.start)
      for (let index = 1; index < ordered.length; index += 1) {
        if (ordered[index].start <= ordered[index - 1].end) {
          return {
            action: 'apply',
            ok: false,
            rendered: `context edit not applied: folds #${ordered[index - 1].fromBlock}-#${ordered[index - 1].toBlock} and #${ordered[index].fromBlock}-#${ordered[index].toBlock} overlap; send them as one span, or re-survey and send every fold in one call — the table now has ${table}`
          }
        }
      }
      if (folds.length === 0) {
        return {
          action: 'apply',
          ok: false,
          rendered: 'context edit not applied: folds is empty, so the call would change nothing'
        }
      }
      const items = foldsToItems(view, folds)
      const result = await adopt(session, state, JSON.stringify({ items }), 'tool', folds)
      // Only a committed fold renumbers the table; a refusal left the surface as the numbers describe it.
      if (result.ok === true) state.foldedTable = true
      return { action: 'apply', ok: result.ok === true, rendered: state.status ?? '' }
    }
  }
}

/**
 * Render the block table plus the size summary `survey` prints. Mirrors `block_map`/`survey` from the
 * former Python helper: block numbers are positions, so they stay legal endpoints after any edit.
 */
export function renderSurvey(session, state, options = DEFAULTS, preview = 50, top = 10) {
  const view = withPrices(buildItems(session, options.maxItemChars ?? 0), state)
  const ranges = blockRanges(view)
  const tokens = item => tokensOf(item)
  const live = view.filter(item => !isMeterItem(item))
  const lines = []
  // `items=` counts surface items with meter lines removed, while block numbers include them, so the
  // two numbers differ and a model that reads `items=` as the block count folds one block too far and
  // pays a refusal. `blocks=` is the number the block table is numbered against.
  lines.push(
    `items=${live.length} blocks=${ranges.length} tok=${short(live.reduce((total, item) => total + tokens(item), 0))}`
  )
  const byRole = new Map()
  for (const item of live) {
    const slot = byRole.get(item.role) ?? [0, 0]
    slot[0] += 1
    slot[1] += tokens(item)
    byRole.set(item.role, slot)
  }
  if (byRole.size > 0) {
    lines.push(
      [...byRole]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([role, [count, size]]) => `${role}=${count}/${short(size)}`)
        .join(' | ')
    )
  }
  const meters = view.filter(isMeterItem)
  if (meters.length > 0) {
    lines.push(`meters=${meters.length} (${short(meters.reduce((total, item) => total + tokens(item), 0))}, drop)`)
  }
  if (state?.lastStepInput > 0) lines.push(`request=${short(state.lastStepInput)}`)
  // The part no edit can reach, priced by the harness rather than by subtracting an estimate from the
  // request: the model needs it to see why `tok=` (foldable) is smaller than `request=`.
  const fixed = state?.breakdown
  if (fixed !== null && fixed !== undefined) {
    lines.push(`fixed=system ${short(fixed.systemTokens)} + tools ${short(fixed.toolsTokens)}`)
  }

  const blockOfSeq = new Map()
  ranges.forEach((range, index) => {
    for (let at = range.start; at <= range.end; at += 1) blockOfSeq.set(view[at].seq, index + 1)
  })
  const big = [...live].sort((a, b) => tokens(b) - tokens(a)).slice(0, top)
  if (big.length > 0) {
    lines.push(
      'big: ' +
        big
          .map(item => {
            const block = blockOfSeq.get(item.seq)
            return `${item.seq}:${String(item.role)[0]}:${short(tokens(item))}${block === undefined ? '' : `@#${block}`}`
          })
          .join(' ')
    )
  }

  for (const [index, range] of ranges.entries()) {
    const blockItems = view.slice(range.start, range.end + 1)
    const seqs = blockItems.map(item => item.seq)
    const span = seqs.length === 1 ? `${seqs[0]}` : `${seqs[0]}-${seqs[seqs.length - 1]}`
    const size = blockItems.reduce((total, item) => total + tokens(item), 0)
    const text = blockItems
      .map(item =>
        String(item.text ?? '')
          .replace(/\s+/g, ' ')
          .trim()
      )
      .join(' ')
      .trim()
    const tail =
      text.length === 0 ? '' : ' ' + [...text].slice(0, preview).join('') + ([...text].length > preview ? '…' : '')
    lines.push(`#${index + 1} ${span} ${short(size)}${range.meter ? ' meter' : ''}${tail}`)
  }

  const users = view.filter(item => item.role === 'user' && !isMeterItem(item))
  if (users.length > 0) {
    lines.push(
      'user: ' +
        users
          .slice(0, top)
          .map(item => `${item.seq}:${short(tokens(item))}`)
          .join(' ') +
        (users.length > top ? ` +${users.length - top}` : '')
    )
  }
  return lines.join('\n')
}
