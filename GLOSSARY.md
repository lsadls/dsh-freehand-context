# Freehand Context

A session's context treated as an editable file: the plugin mirrors the surface the harness will send,
folds concluded evidence into summaries, and keeps the fold reversible.

## Surface

**Surface**:
The message list the harness will send on the next request — the only thing a curation acts on.
_Avoid_: transcript, history, conversation, context window

**Item**:
One entry on the **Surface**, identified by its durable **seq**.
_Avoid_: message, node, entry

**Seq**:
The durable id of an **Item**. Positions shift when a **Fold** commits; seqs do not.
_Avoid_: index, id, offset

**Mirror**:
The file that renders the **Surface** as editable items, one per **Item**. A convenience only: the
**Surface** is the source of truth and the file is rebuilt from it after every **Commit**.
_Avoid_: context file, snapshot, cache

**View**:
The **Mirror**'s items as this session last wrote them; `written` tells a re-read from an edit.
_Avoid_: buffer, copy

**User utterance**:
A user-role **Item** the user typed. Kept verbatim and in order: no **Fold range** covers it and no
edit rewrites it.
_Avoid_: user message, user turn, prompt

**Snapshot**:
A user-role **Item** the host re-sends whole — the workspace instructions, a skill invocation, a
runtime-context block. Only the newest copy of a kind stays: `planEdits` retires the older ones, and a
skill's newest copy is kept as its name and one-line description.
_Avoid_: injection, system prompt

**Instruction snapshot**:
A user-role **Item** the host injects carrying the workspace instructions. The host re-sends the whole
document, so a later snapshot supersedes every earlier one. Editable history, not a **User utterance**.
_Avoid_: system prompt, rules message, AGENTS.md block

**Instruction snapshot in force**:
The last **Instruction snapshot** on the **Surface** — the instructions the model is working under.
Neither folded nor rewritten; every earlier snapshot is retired without being asked, since the one in
force already supersedes it.
_Avoid_: current prompt, active rules

**Note**:
A user-role **Item** the plugin wrote itself — the **Summary** of a **Fold**, or an edit's
replacement. A **Fold**'s **Summary** is committed wrapped in `<summary>…</summary>` so it never
reads as the user's own words; another note stays plain.
Editable history, unlike a **User utterance**; a block holding one note is marked `summary` in the
survey table and delegated listing.
_Avoid_: fold message, synthetic message

## Folding

**Block**:
The smallest foldable unit: an assistant **Item** plus every tool result answering its calls.
Numbered from 1 in table order, and the same numbers reach the delegated prompt, the **Survey** and
`fhcxt`, so a plan that reads correctly folds the intended span.
_Avoid_: turn, group, chunk

**Fold**:
Replacing a run of **Blocks** with one **Summary** **Item**.
_Avoid_: prune, compress, truncate, drop

**Fold range**:
The inclusive `#from-#to` **Block** range a **Fold** covers.
_Avoid_: span, window, segment

**Run**:
The consecutive **Blocks** between two **User utterances** that a **Fold range** may cover. A
**Survey line** at either end of a run is trimmed; one in the middle stays inside it.
_Avoid_: segment, span, chunk

**Span**:
The inclusive **Item** seq range an edit replaces.
_Avoid_: range, window

**Summary**:
The text a **Fold** leaves in place of its **Fold range**: the conclusions the next step needs —
what holds now, with the paths and commands it depends on, and any work still open. No `Next:` line,
no narration of what happened. Advisory shape, never checked.

**Cache break**:
The cost of a **Fold**: every **Block** below its first folded one is re-prefilled, so a shallow
**Fold** pays again on the next step.
_Avoid_: cache miss, invalidation

**Recall**:
Reading a **Fold**'s original **Items** back from the session log.
_Avoid_: undo, restore, revert

## Curation

**Curation**:
Choosing and committing **Folds** so the next request carries the conclusions instead of the
evidence.
_Avoid_: compression, pruning, compaction, summarization

**Commit**:
Writing a **Fold** to the session as a durable **Surface** replacement. A commit is replayable,
visible, and priced immediately.
_Avoid_: apply, save, write

**Adopt**:
The one commit path a **Mirror** edit, the `apply` action and a delegated **Plan** all take, so the
rules cannot differ by entry point.
_Avoid_: validate, accept, ingest

**Plan**:
The **Fold ranges** a delegated run proposes, before **Adopt**.
_Avoid_: patch, proposal, diff

**Refusal**:
A rejected **Plan** or edit, carrying the reason and the table's current size so a retry needs no
second **Survey**. Atomic: nothing is half-applied, and the bytes written stay in the file.
_Avoid_: error, rejection, failure

**Delegated curation**:
An auxiliary model producing the **Plan** in place of the main model. Off by default: one extra
request per firing.
_Avoid_: auto-compaction, background fold

## Signalling

**Survey line**:
The one user-role **Item** the plugin appends on a step that must curate or that reports a **Status
line**. Re-injected every step, so it is never a **Fold range** endpoint.
_Avoid_: notice, meter, nudge, alert

**Status line**:
The `fhcxt status:` line a **Survey line** may carry: what the last **Commit** did, or why the last
edit was refused. Announced once, not on every retry.
_Avoid_: report, log line, feedback

**Trigger**:
The condition that makes a **Survey line** appear. Two named ones, and they ask for different work.
_Avoid_: condition, rule

**Budget**:
The context size above which the **Trigger** fires as `over budget`.
_Avoid_: line, limit, cap, threshold

**Growth threshold**:
The growth since the last **Commit** that fires the **Trigger** as `growth only:`. The evidence still
in use has to survive that **Fold**.
_Avoid_: delta, drift, slope

**Aim**:
The size a **Curation** should reach, printed by the **Survey**. Without it a model folds until the
**Budget** is behind it and stops.
_Avoid_: target, goal, floor

**Fold shape**:
The **Runs** the **Survey** names in its `hint:` field: every foldable **Block**, first to last.
_Avoid_: hint, suggestion, recommendation

**Survey**:
The **Block** table, its size summary and the **Fold shape**, printed on demand.
_Avoid_: report, listing, map

**Step**:
One request/response cycle. The **Survey line** counts its own steps, because the host's step
counter restarts every turn.
_Avoid_: round, iteration, cycle
