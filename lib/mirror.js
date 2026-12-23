/**
 * The mirror: the context file this session writes for the model to edit.
 *
 * `write` is the only place the file is produced, so the document shape and the surface snapshot
 * cannot drift apart. The document is `{ items }` and nothing else: the prose header (`file`,
 * `how_to_edit`) was ~480 tokens a model paid again every time it opened the file, and `status` and
 * `usage` repeated what the survey line and its `request=` already print — no reader took either back
 * (`planEdits` reads `document.items` alone). The edit contract lives in the refusal messages, which
 * name the rule that was broken, and in `docs/learn/the-surface-and-its-mirror.md`.
 *
 * @module lib/mirror
 */
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
/**
 * Build the file writer for one plugin instance. The writer owns the file only: what a write means
 * for the session (`surface.written`/`blocked`/`view`) is `state.surface.recordWrite`, so the
 * document shape and the state migration stay apart.
 * @param debug - diagnostic sink.
 * @returns `{ write(state, items) }` — returns the text written.
 */
export function createMirror({ debug }) {
  const write = (state, items) => {
    debug(`write: ${items.length} items`)
    const document = { items }
    const json = `${JSON.stringify(document, null, 1)}\n`
    mkdirSync(dirname(state.path), { recursive: true })
    const temporary = `${state.path}.tmp`
    writeFileSync(temporary, json, 'utf8')
    renameSync(temporary, state.path)
    state.surface.recordWrite(json, items)
    state.status.reset()
    return json
  }
  return { write }
}
