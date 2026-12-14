/**
 * The mirror: the context file this session writes for the model to edit.
 *
 * `write` is the only place the file is produced, so the document shape, the `usage` block and the
 * surface snapshot cannot drift apart. It takes the items and the status line; it never reads the
 * session, which is what makes the file reproducible from a state snapshot.
 *
 * @module lib/mirror
 */
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { pricedToken } from './surface.js'

const HOW_TO_EDIT = [
  'This file mirrors your context: the messages the model will be sent, in order, with durable ids. Edit it with any tool (bash, python, jq, sed) to manage your own memory.',
  'Change an item\'s "text" to replace that message in place. What you delete there is gone from your context, so shorten what you no longer need.',
  'To swap a whole span of consecutive items for one message of your own, add an item with "replaces": [startSeq, endSeq] and the "text" that should stand in its place. Both ids must be items listed below, and "startSeq" must come first. Dropping items without a "replaces" entry also works: the framework folds each run of dropped items into one short note.',
  'Everything you fold into one "replaces" span must stay together: if the span contains an assistant item with "toolCalls", it must also contain the tool results answering those calls, and the other way round. Otherwise the request would carry a tool call without its result and be rejected.',
  'A tool result can be shortened in place but never removed (a dropped one becomes a short placeholder, because its call is still in your context); an assistant reply cannot be rewritten in place, only covered by a "replaces" span; an item you add must have role "user".',
  'Existing items cannot be moved past one another in place. To reorganize a section, use "replaces": [startSeq, endSeq] to rewrite that span in the order you want.',
  'Ids come from the surface: after an edit lands, the replacement keeps living as a new item with a new "seq", and the next version of this file lists it. Items added after you last read this file are kept as they are and cannot be rewritten until the next mirror, so run fhcxt survey for the current ids instead of guessing one.',
  'Your edit applies before the next model call. An invalid edit is refused as a whole and named in the reminder line after "status"; nothing is overwritten, so fix the file and it applies on the next turn.'
]

/**
 * Build the file writer for one plugin instance.
 * @param debug - diagnostic sink.
 * @returns `{ write }`.
 */
export function createMirror({ debug }) {
  // `usage` is the provider's count for the request that carried *these* items. It must be null when
  // the items were just edited: the last usage describes the pre-edit surface, and pairing it with the
  // folded items would report a `fixed` overhead that is really the folded amount.
  const write = (state, items, status, usage = null) => {
    debug(`write: ${items.length} items, ${status === null ? 'no status line' : 'status line'}`)
    // `usage` covers the system prompt, the tool definitions and the injected skill/AGENTS text that
    // `items` cannot see. Without it the file (and every number the survey action prints from it)
    // describes only the foldable half of the context, and the model reads a 7.5k surface as a 14.5k
    // request. Host-written, never edited by the model.
    const document = {
      file: 'This file is your context: the messages the model will be sent, in order, with durable ids. You may rewrite it however you like.',
      how_to_edit: HOW_TO_EDIT,
      status,
      usage:
        usage === null || usage <= 0
          ? null
          : {
              request: usage,
              items: Math.round(items.reduce((total, item) => total + pricedToken(item, state.reminder), 0))
            },
      items
    }
    const json = `${JSON.stringify(document, null, 1)}\n`
    mkdirSync(dirname(state.path), { recursive: true })
    const temporary = `${state.path}.tmp`
    writeFileSync(temporary, json, 'utf8')
    renameSync(temporary, state.path)
    state.surface.written = json
    state.surface.blocked = null
    state.surface.view = items
    state.status.text = status
    state.status.reset()
  }
  return { write }
}
