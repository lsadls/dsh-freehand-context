/**
 * The prompt and the reply: what the auxiliary model is asked for, and what its answer means.
 *
 * The listing numbers blocks, so the plan the model returns resolves against the same table the
 * `survey` action prints. `foldsToItems` turns accepted ranges back into the file's `items` shape.
 *
 * @module lib/prompt
 */
import { blocks } from './blocks.js'
import { intakeFolds, PLAN_VOICE } from './foldIntake.js'

const SUMMARY_TIERS = [
  [5_000, 250],
  [20_000, 450],
  [Infinity, 900]
]

/** The same tiers as a phrase a prompt can carry: a target for the delegate, nothing enforces it. */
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

export function curationPrompt(view, options, extra = {}) {
  const { fullText = false, targetTokens = null } = extra ?? {}
  // `ret:#m` needs the block that issued the call, so index callIds before rendering: the model cannot
  // honour "never split a call from its result" while the listing hides which result answers which
  // call, and it violated that rule on every large listing.
  const table = blocks(view)
  const blockOfIndex = new Map()
  for (const block of table) {
    for (let at = block.start; at <= block.end; at += 1) blockOfIndex.set(at, block.number)
  }
  const callerOf = new Map()
  view.forEach((item, index) => {
    for (const call of item.toolCalls ?? []) callerOf.set(call.id, blockOfIndex.get(index))
  })
  const lines = table.map(block => {
    const head = block.items[0]
    const roles = block.items.map(item => item.role).join('+')
    const marks = []
    const calls = head.toolCalls ?? []
    if (calls.length > 0) marks.push(`calls:${calls.length}`)
    // The snapshot in force is off limits, and the delegate cannot see the validator: mark it here or
    // the plan is refused and the call is wasted. `survey` marks a re-injected line, which
    // `planEdits` retires on its own: the delegate is told so it spends no range on one.
    if (block.authority !== undefined) marks.push('instructions')
    if (block.survey) marks.push('survey')
    // A folded block is the note a previous fold (or a retired snapshot) left: the delegate is told
    // not to spend a range on one alone, the same trimming `tailHint` applies.
    if (block.folded) marks.push('summary')
    for (const item of block.items) {
      if (item.role !== 'tool' || item.callId === null || item.callId === undefined) continue
      const caller = callerOf.get(item.callId)
      marks.push(caller === undefined ? 'ret:?' : `ret:#${caller}`)
    }
    const tag = marks.length > 0 ? ` ${marks.join(' ')}` : ''
    if (fullText) {
      const body = block.items
        .map(item => {
          const parts = []
          if (typeof item.text === 'string' && item.text.length > 0) parts.push(item.text)
          for (const call of item.toolCalls ?? []) {
            const args = typeof call.arguments === 'string' ? call.arguments : JSON.stringify(call.arguments)
            parts.push(`[tool call ${call.name} ${call.id}] ${args}`)
          }
          return `[${item.role}] ${parts.join('\n')}`
        })
        .join('\n')
      return `#${block.number} ${roles}${tag} ${Math.round(block.tokens)}\n${body}`
    }
    const preview = block.items
      .map(item => (item.text ?? '').replace(/\s+/g, ' ').trim())
      .filter(text => text.length > 0)
      .join(' ')
      .slice(0, 120)
    return `#${block.number} ${roles}${tag} ${Math.round(block.tokens)} ${preview}`
  })
  return [
    // The pairing rule is the one a free model keeps violating, and it cannot be applied without
    // working through the `calls:N`/`ret:#m` marks: an earlier "Do not reason" line (added to stop a
    // 1200-token budget being eaten by reasoning) made the model answer the first plausible range and
    // split call/result pairs. The budget is now 32000, so the reasoning is welcome — only the output
    // format is constrained.
    'Work out the pairing before answering: for each range you propose, every `calls:N` block inside it must have all N of its results inside it, and every `ret:#m` inside it must have block m inside it. Then answer with one JSON object and nothing else.',
    fullText
      ? "You compress a coding agent's context. Below is its current context in file order: for each block, a header `#block role [calls:N|ret:#m] tok` line followed by the block's full untruncated text (`[tool call name id]` lines are assistant tool-call arguments). A block is one assistant turn together with the tool results that answer its calls — the smallest unit that can be folded, and the same unit the survey action prints. Block numbers run 1..N from top to bottom."
      : "You compress a coding agent's context. Below is its current context in file order: one line per block, `#block role [calls:N|ret:#m] tok preview`. A block is one assistant turn together with the tool results that answer its calls — the smallest unit that can be folded, and the same unit the survey action prints. Block numbers run 1..N from top to bottom.",
    'A line marked `calls:N` is an assistant block that issued N tool calls; `ret:#m` is the tool result answering the call in block m; `ret:?` answers a call that is no longer listed and has no partner constraint. A line marked `instructions` is the workspace instructions in force: never put it in a range. A line marked `survey` is a re-injected survey line the plugin retires by itself: leave it out of every range, since it is dropped whether or not you keep it.',
    // Fold by default, keep as the exception: a plan that only folds the two biggest blocks answers
    // "get under the line" and leaves the surface one step away from the same trigger, which is how a
    // 130k surface was compressed to 100k and asked again. The judgement is not size but whether a
    // later step needs the exact bytes, which is the one thing a summary cannot carry.
    'Fold by default. Four kinds of block must stay as text: exact diffs, error text, code waiting to be pasted, and hashes or byte-exact values. Everything else folds — tool logs, file dumps, repeated survey output, finished investigations — however large or small.',
    'Keep: every user message stays verbatim and in order, so never include a user block in a fold range; conclusions and evidence still in use also stay. A line marked `summary` is a note a previous fold left: it is already the compressed form of what it replaced, so never fold one on its own — a summary of a summary carries less and costs an answer. Leave it outside your ranges unless it sits between blocks you are folding anyway, where the range subsumes it. The last few blocks are the step you are in: leave them unless their output is already concluded — folding them leaves you without what you just did.',
    'Rules: "from" and "to" are block numbers from this list, read in the listed top-to-bottom order — they are NOT seq numbers, and seqs are not monotone in file order; from <= to; ranges must not overlap; a range must contain at least one tool item; a range containing `ret:#m` must also contain block m, and a range containing `calls:N` must contain all N of its results — so a range never ends on a `calls:N` block.',
    // The cache rule is stated as a shape, not as a preference: a request reuses the prompt cache only up
    // to the earliest block it folds, so the model's habitual "fold one small middle range" pays the whole
    // tail once and keeps it — which is how a session folded three early spans, left 60% of the surface
    // below them, and then paid for four more folds in later steps.
    'Prompt cache: a request reuses the cached prefix only up to the earliest block you fold, and every block below that point is re-sent uncached while still counting against the window. So answer with one of two shapes: (a) one range that ends at the last block — nothing below it, so the fold costs its summary alone; or (b) if the first range starts early, fold every block you have concluded down to that same block in this answer. Never fold a small middle range and leave large concluded blocks below it, and never split the folds across several answers.',
    // R3: the summary is the smallest sufficient set, not a shortened copy. Nothing checks the reply
    // against it: a refused plan costs the delegate a whole extra call, and a note on an applied fold
    // only spends output restating what the prompt already asked for.
    // The length is only a target stated here: a hard cap made the model re-send the same summary
    // until it fit, and each round costs more output than the extra cached input.
    ...(Number.isFinite(targetTokens) && targetTokens > 0
      ? [
          `Overall target: the user is about to pay an uncached main-model request for whatever context remains, and wants it down to roughly ${targetTokens} tokens. Fold aggressively into a few large contiguous ranges (one range reaching the last foldable block is best) so only user messages, protected instructions and the current live tail stay verbatim, and keep every summary compact and dense.`
        ]
      : []),
    `Answer with one JSON object and nothing else: {"folds":[{"from":<block>,"to":<block>,"summary":"<a target length from the folded span's total tokens: ${summaryTiersText()}. Aim near it but prefer carrying a conclusion over hitting it. Conclusions only: state what holds now, with the exact paths and commands it depends on, and any work still open. No 'Next:' line and no narration of what happened.>"}]}`,
    'An empty folds array is a valid answer when nothing is worth folding.',
    '',
    ...lines
  ].join('\n')
}

/** Pull the plan out of a model reply, tolerating fences and prose around the object. */
export function parseCurationPlan(text, view) {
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
  // One table for the bounds, the span indices and the legality check: the numbers in the reply are the
  // ones `curationPrompt` printed, so nothing here may resolve against a second numbering.
  const table = blocks(view)
  // The judgement is `lib/foldIntake.js` — the same module the `apply` action runs — in the voice the
  // delegated plan speaks: the listing's wording, and the plan is rejected on its first problem.
  const { folds, problems } = intakeFolds({ view, table, entries: document.folds, voice: PLAN_VOICE })
  if (problems.length > 0) {
    const problem = problems[0]
    return { reject: problem.label === null ? problem.detail : `${problem.label}${problem.detail}` }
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
