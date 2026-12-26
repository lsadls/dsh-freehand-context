# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [2.4.0] — 2026-12-26

### Fixed

- Hardened pre-step superseded-instruction retirement: adjacent notices now merge into one range only when they are also adjacent on `session.surface.nodes` (never spanning and replacing a hidden live `system/message` update between them), ranges carry `pos` for `commitPlan`'s ordering, and a refused `commitPlan` is caught and re-mirrored instead of throwing out of `agent/pre-step` and aborting the turn. `lib/step.js`, `test/fhcxt.test.js` updated.
- Per-file `agent-instructions` reconciliation notices (`Updated instructions from: ...`) no longer displace or retire the full workspace-instruction baseline. Baselines are now identified by the host's `source.baseline === true` stamp (carried onto mirror items as `baseline: true`) rather than message text, so `apply` keeps protecting the real baseline instead of retiring it and provoking a post-apply baseline re-injection. When the host's `dsh-agent-instructions` pre-step hook does insert a fresh full baseline into `decision.messages` after `next()`, `lib/step.js` retires all superseded baselines and per-file `Updated instructions` notices immediately in that same pre-step (before the request is sent, and rewriting the mirror when pristine) instead of waiting for another `apply`; it also retires superseded instructions once a surface baseline is in the model's last mirror view. Gate-owed surfaces are left untouched. `lib/surface.js`, `lib/step.js`, `test/fhcxt.test.js`, `docs/reference/instructionAuthority.md`, `docs/reference/planEdits.md`, `docs/learn/folding.md` updated.

- `/fhcxt-aux` result and failure `text` now use a short first line plus real newline-separated details (instead of flattening `apply` output into one `—`-joined line): the host `GenericCommandCard` only sets an expandable `body` when `text` contains `\n` and renders the summary with `nowrap`/ellipsis, so single-line output was both truncated and unexpandable. `commitPlan` now accepts `tokenMeter` (passed from `state.tokenMeter` by `curation.js` and `step.js`) and commits a log-only `compaction/prune` shadow-price event together with every surface `replace` (ranges and single-node `edit` replacements alike) in one atomic `session.append` batch — pricing only an exact current surface span (never the mirror's fallback `seqs`), so a refused replacement never leaves an orphan shadow-price event or an invalid span in the durable log — while token-meter's `contextPressure` and `contextBreakdown` projections fold the real negative delta and the UI's context occupancy/breakdown popover refreshes immediately rather than after the next conversation turn. `lib/plan.js`, `lib/curation.js`, `lib/step.js`, `lib/delegate.js`, `lib/command.js`, `test/command.test.js`, `docs/learn/folding.md`, `docs/learn/delegated-curation.md` updated.

- Review fixes for `/fhcxt` and `/fhcxt-aux`: `/fhcxt`'s follow-up message now uses `source.kind: 'fhcxt-command'` instead of `'user'`, so it is neither retired as a survey line nor treated as a protected user utterance — it can be folded later and `apply`'s `Continue user's last request:` anchor still names the person's last real message instead of repeating the survey table. Its handler also sets a one-shot `state.table.skipNextStep()` consumed by `step.js` on the next pre-step (after `turnStarted()` releases the gate and after adopt/measurement), so the follow-up turn does not receive a second survey table whose block numbers include the follow-up message itself. `/fhcxt-aux` now renders its table with `renderSurveyLines` from the single post-`prepareCall` snapshot instead of calling `deliverSurvey`, never arming `state.table` on the shared session or leaving stale table cleanup to race a main turn; on failure it restores the prior `state.status` text/fresh pair. It sends purpose `AUX_COMMAND_PURPOSE` (`freehand-fhcxt-aux`) instead of `CURATE_PURPOSE` so `llm-pi-ai/request-headers` never stamps the magpie free-pool routing header onto `auxiliary-model` or an explicit provider/model. It checks `agent.status === 'idle'` before each LLM round and before every `apply`, and includes `skipped:` details from partial `apply` commits in the UI result text. `lib/table.js`, `lib/step.js`, `lib/surveyCommand.js`, `lib/options.js`, `lib/delegate.js`, `lib/command.js`, `test/surveyCommand.test.js`, `test/command.test.js`, `docs/reference/toolGate.md`, `docs/reference/apply.md`, `docs/learn/the-survey-line.md`, `docs/learn/delegated-curation.md` updated.

### Added

- Main-model `/fhcxt` slash command (`lib/surveyCommand.js`, registered independently of `curateCommand` and `/fhcxt-aux`): runs `deliverSurvey` inside the handler and, when `hint:folds=` exists, enqueues the table via `agent.followup` with `source.kind: `fhcxt-command`` `+
- `/fhcxt-aux [provider/model]` slash command (`curateCommand` config, default `'fhcxt-aux'`, `''` disables): runs compression without opening a main-model turn. Empty input uses the host's `auxiliary-model` shared setting (falling back to `curateDelegationProvider`/`Model` when absent); explicit input must be `<provider>/<model>` (split on the first `/`). The plugin runs `fhcxt survey` itself, gives the survey table plus full untruncated context and the `fhcxt` tool schema to that model via `llm.prepareCall`/`stream` (or `llm.stream` fallback), and drives up to 6 tool rounds until a real `fhcxt apply` commits (`APPLY_VOICE` partial acceptance, `origin: 'tool'` silent next-step status, `commandTargetTokens` default 4000 as the size target). Both success and failure exits release the delivered-table gate and fresh status so the main model never inherits a table it has not seen; running agents and concurrent invocations are refused. `lib/command.js` added; `lib/delegate.js` returns `curateFull` alongside `curate`. `lib/options.js`, `lib/delegate.js`, `lib/command.js`, `index.js`, `test/command.test.js`, `docs/reference/config.md`, `docs/reference/apply.md`, `docs/learn/delegated-curation.md`, `locale/*.json`, `README.md`, `AGENTS.md` updated.

### Changed

- The delivered survey table's lifecycle has one owner, `lib/table.js`: `state.table` (`delivered`, `foldCommitted`, `surfaceReplaced`, `turnStarted`, `owed`, `staleRefusal`, `toolRefusal`) replaces the `state.gate` facet, the `state.foldedTable` flag and the three guard functions in `lib/blocks.js`, and `deliverSurvey` is the one delivery the pre-step hook and the `survey` action both take (the gate no longer depends on matching the rendered `hint:` text). Sizing moved to `lib/sizing.js` (`estimate`/`measure`/`record`/`scanUsage`, `pendingTokens`, `anchoredSize`; the estimators keep their public names); `lib/foldIntake.js` holds the single fold judgement both `apply` and the delegated plan run, each with its unchanged refusal wording; `lib/mirror.js` returns the text it wrote and leaves the state migration to `state.surface.recordWrite`. No model-visible text changes. `lib/table.js`, `lib/sizing.js`, `lib/foldIntake.js`, `lib/blocks.js`, `lib/curation.js`, `lib/mirror.js`, `lib/prompt.js`, `lib/state.js`, `lib/step.js`, `lib/surface.js`, `lib/survey.js`, `lib/surveyText.js`, `lib/tool.js`, `index.js`, `test/fhcxt.test.js`, `AGENTS.md`, `docs/reference/toolGate.md`, `docs/reference/parseCurationPlan.md`, `docs/learn/blocks.md`, `docs/learn/delegated-curation.md` updated.

- The `fhcxt` tool schema keeps only its top-level description: parameter-level descriptions are removed, with the one-call batching rule and `maxChars: 0` behavior folded into the tool description. `lib/tool.js`, `test/fhcxt.test.js`, `docs/reference/fhcxt-tool.md` updated.

## [2.3.0] — 2026-12-20

### Changed

- The `fhcxt` tool description's `survey` line now says what the table's size line carries: `request=` last request size (`context=` the estimate before any usage), `aim=` fold target size — the only model-visible explanation of those two fields. `lib/tool.js`, `test/fhcxt.test.js`, `docs/reference/fhcxt-tool.md`, `docs/learn/the-fhcxt-tool.md` updated.
- The plugin-written note wrapper is renamed `<fhcxt>…</fhcxt>` → `<summary>…</summary>` across the system-prompt section, `commitPlan`, the survey preview strip, docs and tests. `lib/plan.js`, `lib/survey.js`, `index.js`, `test/fhcxt.test.js`, `GLOSSARY.md`, `docs/reference/fhcxt-tool.md`, `docs/reference/renderSurvey.md`, `docs/reference/systemPromptSection.md`, `docs/learn/folding.md`, `docs/learn/the-fhcxt-tool.md`, `docs/quick-start/setup.md` updated.

### Removed

- The survey table no longer prints `blocks=`, `tok=`, the survey count (`surveys=`), the per-role token split, `fixed=system … + tools …` or each block's own size: a fold is chosen from the block lines (`#n firstSeq-lastSeq [mark] preview`) and the `hint:` array, so those counts rode on every survey without changing a decision. The size line (`request=`/`context=` with `aim=`), the block lines and the `hint:` stay; `renderSurvey` no longer prices its view. `lib/survey.js`, `lib/surface.js`, `lib/surveyText.js`, `test/fhcxt.test.js`, `docs/reference/renderSurvey.md`, `docs/learn/the-survey-line.md`, `docs/learn/the-fhcxt-tool.md`, `docs/reference/contextBreakdown.md`, `GLOSSARY.md` updated.

### Fixed

- Only a fold's summary text is committed wrapped in `<summary>…</summary>`: an in-place rewrite, an added item and a retirement's own line stay plain — wrapping every note was a bug. `lib/plan.js`, `test/fhcxt.test.js`, `docs/reference/fhcxt-tool.md`, `docs/learn/the-fhcxt-tool.md`, `docs/learn/folding.md`, `GLOSSARY.md` updated.
- The `[...]` placeholder lines the plugin wrote after every prune or retirement are gone: a retirement that leaves no text (`[survey retired: N messages]`, `[superseded snapshot retired: N messages]`) and a pruned range (`[context pruned: N messages]`) commit empty text, and a dropped tool result is left empty (`[pruned]` removed), so no marker pollutes the context. `lib/plan.js`, `test/fhcxt.test.js`, `docs/reference/planEdits.md` updated.

## [2.2.0] — 2026-12-20

### Added

- The plugin registers a system-prompt section (`freehand:context`, order 100) stating that the model manages the context, `<fhcxt>` blocks are plugin-written summary rather than user input, `fhcxt` is called when injected automatically or when the user asks to compress, and a committed `apply` continues the user's task instead of stopping. `index.js`, `test/fhcxt.test.js`, `docs/reference/systemPromptSection.md`, `docs/learn/the-fhcxt-tool.md`, `docs/quick-start/setup.md` updated.
- Every note the plugin commits is wrapped in `<fhcxt>…</fhcxt>`: fold summaries, in-place rewrites, added items and retired-line markers leave `commitPlan` tagged, so a transcript of `user`-role items still distinguishes the plugin's own lines from the user's words (text already tagged is left alone). `lib/plan.js`, `test/fhcxt.test.js`, `docs/learn/folding.md`, `GLOSSARY.md`, `docs/reference/fhcxt-tool.md` updated.
- A committed `apply` reply ends with `Continue user's last request: <last user utterance>`: after folding, every folded answer is a user-role note and the newest line no longer marks the question in flight, so the reply names the last real user message to answer. Refusals carry no such line. `lib/tool.js`, `test/fhcxt.test.js`, `docs/reference/fhcxt-tool.md`, `docs/learn/the-fhcxt-tool.md` updated.

### Changed

- The survey table marks a plugin-note block `summary` instead of `note`, and the role-size split counts plugin notes as `summary`; the delegated listing also marks folded blocks `summary`, matching the system prompt's wording that `<fhcxt>` content is summary. `lib/survey.js`, `lib/prompt.js`, `test/fhcxt.test.js`, `GLOSSARY.md`, `README.md`, `docs/reference/renderSurvey.md`, `docs/reference/curationPrompt.md`, `docs/reference/isUserUtterance.md`, `docs/reference/tailHint.md`, `docs/learn/blocks.md`, `docs/learn/why-user-turns-survive.zh.md` updated.
- A survey preview strips the outer `<fhcxt>`/`</fhcxt>` wrapper from a plugin-note block; user utterance text keeps any tags verbatim. `lib/survey.js`, `test/fhcxt.test.js`, `docs/reference/renderSurvey.md` updated.

## [2.1.1] — 2026-12-20

### Changed

- The `fhcxt` tool description, `range` schema, empty-recall refusal and docs now state that `recall` takes the folded originals' own seqs, not the replacement note's seq; passing a note seq is reported as `not in any fold`.
- The `fhcxt` description and `folds` schema now state that `from`/`to` are table block numbers (not seqs), that quoted digits are read as integers, and that every `""` must be replaced by a non-empty conclusions-only summary. The tool normalizes quoted integers instead of skipping the whole batch; non-numeric strings still refuse with `need integer block numbers`. `lib/blocks.js` owns the one `blockNumber` normalizer shared with `parseCurationPlan`, accepting quoted digits and an optional `#` prefix. `lib/tool.js`, `lib/prompt.js`, `test/fhcxt.test.js`, `docs/reference/fhcxt-tool.md` updated.

### Fixed

- `fhcxt apply` parses `folds` when a model sends it as a JSON-encoded string instead of an array, and refuses any other non-array whole with the table size. Previously the string was iterated character by character, producing a refusal that named dozens of single-character "folds" and cost another round trip. `lib/tool.js`, `test/fhcxt.test.js`, `docs/reference/fhcxt-tool.md` updated.
- A committed edit no longer lets the assistant's pre-edit usage back into `lastStepInput`: `adopt()` calls `scanUsage()` and then zeroes `lastStepInput`, so a fold from 132k down to 3.7k no longer fires a fresh `over budget` survey with `request=132k` and a second, pointless `apply`. `lib/curation.js`, `test/fhcxt.test.js`, `docs/reference/renderSurvey.md` updated.
- The pre-step hook no longer retires a delivered survey line or injects a fresh table while its gate is armed. A failed `apply` keeps the table it was written against instead of losing the block numbers and needing a second `survey`, and the surface never stacks two block-number tables; retirement and injection resume once the gate opens. `lib/step.js`, `test/fhcxt.test.js`, `docs/learn/the-survey-line.md`, `docs/learn/the-fhcxt-tool.md`, `docs/reference/toolGate.md` updated.

## [2.1.0] — 2026-12-17

### Added

- `docs/learn/why-user-turns-survive.zh.md`: how this compression differs — user utterances stay verbatim, only the AI content between them is folded into summaries; side-by-side before/after comparison with token totals, a system/tools/injected item 0, and the uncached-input cost of the fold.
- `README.md`: the same explanation and comparison block now lead the file, before the install section.

### Changed

- The `fhcxt` tool description and `folds` schema now say the `hint:folds` array is the argument verbatim with every `""` being your summary, sent in the same step with no draft and no second `survey`; a thinking pass between reading the table and sending the call only let the table go stale. `lib/tool.js`, `test/fhcxt.test.js`, `docs/reference/fhcxt-tool.md`, `docs/learn/the-fhcxt-tool.md` updated.
- `fhcxt apply` skips a bad fold entry and names it on a trailing `skipped: fold #a-#b (<reason>)` line instead of refusing the whole batch; the legal runs still commit. Covers wrong shape, non-integer/backwards/out-of-bounds endpoints, an empty summary, a fold over a user message or the instructions in force, a broken call/result pair, and overlapping runs (the first entry keeps its span, the later one is skipped). A batch with nothing legal left is refused with every reason and the table size; the stale guard, empty `folds` and the atomic `adopt` refusal stay hard blocks. `lib/tool.js`, `test/fhcxt.test.js`, `docs/reference/fhcxt-tool.md`, `docs/learn/the-fhcxt-tool.md` updated.
- `fhcxt recall` takes `range: [[fromSeq, toSeq], ...]` instead of `fold`/`seq`: several inclusive seq ranges in one call, resolved in the given order without repeating a seq, each item headed `## seq N [role] (fold F)`, unmatched seqs skipped and listed on a trailing `skipped:` line grouped by reason with consecutive runs compressed (`skipped: not in any fold: 1-4, 7`), since one entry per skipped seq read longer than the recall itself on a wide range. No arguments is a refusal. `lib/tool.js`, `lib/recall.js`, `test/fhcxt.test.js`, `docs/reference/fhcxt-tool.md`, `docs/learn/the-fhcxt-tool.md` updated.
- The `hint:folds` placeholder is the empty string: `hint:folds=[[from,to,""],...]` instead of a repeated `"<summary>"`, which cost 11 characters per fold on a line re-sent every curating step (7 spans: 150 → 87 characters). The array is still the `folds` argument `apply` takes, so it is pasted as it stands; `apply` still refuses an empty summary, and the refusal now names the placeholder (`fold #a-#b has an empty summary; the hint's "" is a placeholder to replace`), so a hint sent without its conclusions cannot commit silently. `tailHint` in `lib/blocks.js`, the `fhcxt` tool description and `folds` schema in `lib/tool.js`, `docs/learn/the-survey-line.md`, `docs/reference/tailHint.md`, `docs/reference/renderSurvey.md`, `docs/reference/fhcxt-tool.md` updated.

## [2.0.0] — 2026-12-15

Breaking: `index.js` exports 24 names instead of 25 (`cacheTailNote` is gone), `createMirror().write`
takes `(state, items)` instead of `(state, items, status, usage)`, and `context.json` is `{ items }`
alone. Everything below is since `1.0.0`.

- `context.json` is `{ items }` and nothing else: the `file` sentence, the 8-paragraph `how_to_edit`
  manual (1,919 characters ≈ 480 tokens paid again on every read of the file), the `status` line and the
  `usage` block are dropped. No reader took them back — `planEdits` reads `document.items` alone, and
  the survey line plus its `request=` already print the status and the provider size. `createMirror`'s
  `write(state, items, status, usage)` becomes `write(state, items)`; `lib/mirror.js` drops
  `HOW_TO_EDIT` and its `pricedToken` import, `lib/step.js` and `lib/curation.js` pass two arguments.
  `docs/learn/the-surface-and-its-mirror.md` states the shape and where the edit contract lives now.

- The survey header carries each fact once: `items=` is dropped (`blocks=` is the numbering basis and a
  second count beside it read as a second block count), the role split counts a plugin note as `note`
  instead of `user` (a live table read `user=58` where 24 were the person's, 33 the plugin's own
  summaries and 1 the instructions snapshot), and `request=`/`context=` merge into one size line — the
  provider's `state.surface.lastStepInput` when measured, else `state.survey.tokens`, which adds a
  chars/3.6 guess at the incoming messages — so a table no longer prints `request=27k` beside a larger
  `context=28k`; `aim=` rides on whichever line prints. `fixed=system … + tools …` stays, with its
  comment corrected: it is the harness's fixed cost, not an accounting identity with `tok=`. Rendered in
  `lib/survey.js`; `docs/reference/renderSurvey.md`, `docs/reference/surveyText.md`,
  `docs/learn/the-survey-line.md` and the `survey` action description in `lib/tool.js` updated.

- `tailHint` and the delegated listing no longer name a folded block — the note a committed fold or a retired snapshot left, a user-role item whose `sourceKind` is not `user` — as a fold target. Folding such a note on its own bought a second-generation summary of a summary: the survey table at seq 1746 offered 22 ranges covering 47,083 tok, 23 of whose 64 blocks were notes worth 4,420 tok in total. `blocks(view)` reports the block's `folded` mark through the new `isPluginNote` predicate (`lib/surface.js`), the same one `survey` uses for its `note` mark; the first attempt keyed the mark on the mirror's `replaces` field, which a surface item never carries, so a live survey still listed every note as an endpoint. `tailHint` trims a folded block from the run endpoints the way it trims `empty` and `survey` blocks, `curationPrompt` marks the block `note` and tells the delegate never to fold one alone, and a note that sits between two foldable blocks still stays inside the span and leaves the request when that fold lands. `docs/learn/folding.md` drops the old "a summary may be folded into a newer summary" rule, and `docs/reference/tailHint.md`, `docs/reference/curationPrompt.md` state the new one.

- `cacheTailNote` is gone, with its note `; tail #a-#b (Xk) pre-filled uncached once after the edit` on committed `apply` and delegated replies: it counted only the blocks below the _last_ folded block, while a prefix cache breaks at the _first_ one, so the figure it reported was wrong whenever a plan folded more than one span (measured: 9,138 uncached prefill against a claimed 3.2k). No cache figure replaces it — the prefix rule is already stated in `docs/learn/folding.md`. The export is dropped (`index.js` public names 25 → 24), `lib/blocks.js` loses the function and its `short` import, `lib/curation.js` drops both call sites, `docs/reference/cacheTailNote.md` is deleted, and `GLOSSARY.md` loses the **Tail** entry it defined.
- The gate refusal and the stale-`apply` refusal are one line each: `only fhcxt may run: call fhcxt apply with the hint:folds entries` and `context edit not applied: run fhcxt survey before retrying`. The table size, the refused tool's name and the per-span shift report (`#a-#b moved up by b-a`) are dropped — they rode in the context the fold is shrinking, and the model already holds the table it must re-read. `state.gate.armed` and `state.foldedTable` are booleans, `gate.arm()` takes no arguments, `gate.refusal(name)` drops `args`, `recordFoldedTable(state)` drops its table size and spans, and `foldedTableRefusal(state)` drops `table`. `docs/reference/toolGate.md`, `docs/reference/fhcxt-tool.md`, `docs/learn/the-fhcxt-tool.md`, `docs/learn/blocks.md` updated.
- A freshly injected survey table clears the renumbering guard (`state.foldedTable`): only a `fhcxt survey` call cleared it, so the first `apply` after an auto-injected table was refused as `the previous apply renumbered this table` although the model had never applied against that table (session-00f0d4ca seq 630 → 634: guard left by the apply at seq 312). `lib/step.js` now calls `clearFoldedTable` where it renders the injected table; `docs/learn/the-fhcxt-tool.md` states it.
- A committed `fhcxt apply` reply prices `after` as `before × surfaceTokens(post) / surfaceTokens(pre)` instead of the token meter's post-edit request pressure: the meter's chars/4 heuristic undercounted ASCII, so folding a large CJK surface reported 27,801 tokens against the provider's 8,695. New `surfaceTokens` (exported, `docs/reference/surfaceTokens.md`) is the calibrated `0.28 × ASCII + 1 × non-ASCII` model fitted per session step pair; it is used only as a ratio on the provider anchor, never as a price, so survey sizes and thresholds keep the harness's numbers. `docs/reference/approxTokens.md`, `docs/reference/fhcxt-tool.md` and `docs/learn/the-fhcxt-tool.md` updated.
- The tool gate lets every `fhcxt` call through, not only `action: "apply"`: a committed `apply` renumbers the table and a retry with the old numbers is refused with `run fhcxt survey before retrying`, so refusing that `survey` too left no legal call at all (deadlock). Other tools stay refused, the refusal now reads `only fhcxt may run after the survey table (…)`, and `docs/reference/toolGate.md` / `docs/learn/the-fhcxt-tool.md` / `AGENTS.md` state the exemption.
- The survey line head is now `Call fhcxt apply at next step` (was `use fhcxt to compress now`), naming the tool and the action a firing step must take; `SURVEY_LINE` still accepts the old head and the older `Use fhcxt` / `[freehand]` / `CURATE` forms, so lines already on surfaces stay survey lines. Docs updated: `docs/learn/the-survey-line.md`, `docs/reference/surveyText.md`, `docs/reference/isSurveyItem.md`, `docs/quick-start/setup.md`, ADR 0004.

## [1.0.0] — 2026-12-15

First public release: the conversation is an editable context file, a survey line
carries the block table when curation is due, and the `fhcxt` tool folds it.
Entries below are the changes since `0.1.2`.

- Added a Chinese-only `README.md`: what the plugin is, install, the full config table with defaults, and the feature list. `docs/quick-start/setup.md` no longer claims the package brings no tool face, since it registers the `fhcxt` tool.
- `reminder` is renamed to `survey` throughout: the module (`lib/reminder.js` → `lib/surveyText.js`), the renderer (`reminderText` → `surveyText`), the predicate (`isReminderItem` → `isSurveyItem`), the state facet (`state.survey`), the block field (`blockRanges` returns `survey`), the survey marks (` survey`, `surveys=N`), the auto-retire tag (`auto: 'survey'`, `[survey retired: N messages]`, summary `a survey line retired by the plugin`), the injected message (`source.kind: 'fhcxt-survey'`) and the config field (`survey`, breaking: the old `reminder` key is still read when `survey` is absent and is not left on the resolved options). The `<fhcxt-reminder>` wrapper tag is gone: the injected message is the trigger/status lines followed by the survey table, and `SURVEY_LINE` still accepts a legacy leading tag so lines already on older surfaces stay survey lines. Docs renamed with it: `docs/learn/the-survey-line.md`, `docs/reference/surveyText.md`, `docs/reference/isSurveyItem.md`; ADR 0004 keeps its filename and records the rename.
- A delivered survey table now gates the tool pipeline: while it is armed, `tools/pre-execute` refuses every call but `fhcxt apply`, and the refusal is the hint — the table's size (`7 blocks, 5.0k tok`), the call that was refused, and the one call that would work. It is armed by the pre-step hook that injects the table and by a `fhcxt survey` call, released by a committed `apply` and by the first step of a new turn, and never armed by a table with no fold span (there would be no `apply` to release it). New facet `state.gate` in `lib/state.js` (`arm`/`release`/`refusal`), documented in `docs/reference/toolGate.md`.
- The pre-step hook retires the reminder lines already on the surface before it renders a fresh table, committing only the reminder ranges of the plan `planEdits` builds: left to `apply`, an ignored trigger would have piled up one full survey table per firing step.

- No `index.md` navigation page exists anywhere in the docs: `docs/learn/index.md` and `docs/reference/index.md` are gone, the quick-start page is `docs/quick-start/setup.md`, and each page's footer links straight to the concept it depends on instead of to an index. The entry point for every page is the `## Docs Index` list in `AGENTS.md`.
- A firing reminder line now carries the `survey` table after the trigger and the status, inside the same `<fhcxt-reminder>` block: the pre-step hook renders it on the spot, so a step the plugin asks to curate folds from the block map without spending a round trip on `fhcxt survey`. A silent step still appends nothing — the table costs tokens, so it arrives only with the trigger that needs it. `reminderText` keeps its contract (trigger and status, or `null`); the table is the hook's addition, and the whole injection is still one reminder block: retired by `planEdits`, no fold endpoint, priced as one.

- A reminder line is retired by the plugin instead of folded by the model: `planEdits` drops every reminder inside `knownSeqs` into a range of its own whether or not the document kept it, so keeping or rewriting one changes nothing, and `tailHint` trims reminder blocks from a run's endpoints so a fold entry is never spent on a line that is already gone. An auto-retired reminder writes `[reminder retired: N messages]` with the summary `a reminder line retired by the plugin` and `source.kind: 'freehand-collapse'`, and it never shares a range with a superseded snapshot.

- A committed `fhcxt apply` answers with `context edit applied: N changes, <before> -> <after> context tokens.` and no reminder line repeats it: the change count was already in the reply, and the `fhcxt status: context edit applied: ...` line that followed once the edited surface was measured was a second copy. `after` is the token meter's post-edit request pressure (`estimate` now returns `totalTokens`) because the edited surface has not been sent yet; `before` is the provider count when one exists and falls back to the pre-edit request pressure otherwise. `state.status.resolveEdit` publishes no status line for a tool edit, while a file edit and a delegated fold still announce theirs.
- `tailHint` names only spans `apply` accepts: a run now breaks on the same per-block `foldRangeProblem` the apply path runs, so an in-flight assistant message whose tool call has no result in the surface (the step that is calling the tool) no longer sits inside a hinted span the validator refuses for splitting a call from its result.
- `foldRangeProblem` has one judgement again: it maps the item index `spanProblem` reports onto a block number instead of re-running the authority and user checks itself, and `spanProblem` returns `{ kind, seq, index }` or `{ kind: 'pairing', detail }`.
- `curationPrompt(view, options)` and `parseCurationPlan(text, view)` drop their `ranges` parameter: both build one `blocks(view)` table and the parser resolves bounds, span indices and legality against it, judging a fold once — instruction snapshot, user message, no tool item, then pairing — instead of twice through two numberings.
- A committed edit clears the renumbering guard: `adopt()` calls `clearFoldedTable(state)`, so a file edit or a delegated fold after an `apply` no longer leaves a refusal describing a table that no longer exists.
- `apply` separates a backwards fold from an out-of-range one: `is backwards; give the lower block number first` versus `is outside the block table (1..N)`.
- A reminder line folds like any other block: the endpoint exemption is gone from `foldRangeProblem`, the delegated prompt and the tool refusal, because the line is re-injected every step and folding it away costs nothing. `tailHint` no longer trims reminder blocks from a run's endpoints, and `survey` drops `not foldable` from the reminder count.
- The `survey` hint is the `folds` argument `apply` takes: `hint:folds=[[from,to,"<summary>"],...]`, pasted with only the placeholder summaries replaced, so no boundary is derived from the table.
- `apply` names every problem in the batch in one refusal (bounds, empty summary, user message, instruction snapshot, pairing, overlap), with the table size, so a retry does not spend a round trip per problem.
- Fold-range legality has one home: new module `lib/blocks.js` owns the block (`blocks(view)` derives `number`, `items`, `seqs`, `tokens` and the `reminder`/`empty`/`user`/`authority` marks once, instead of the survey, the delegated listing, `tailHint` and the tool each re-deriving them from a slice), `foldRangeProblem` judges a block range, `spanProblem` judges any span of items, and the renumbering guard (`recordFoldedTable`/`clearFoldedTable`/`foldedTableRefusal`) moves there from the tool branch. `planEdits`, `parseCurationPlan`, `fhcxt apply` and `tailHint` all read that one judgement and only word the refusal in their own terms, so a new protected item kind is added once. `blockRanges`, `blockIsEmpty`, `tailHint` and `cacheTailNote` keep their exports and move to `lib/blocks.js`, and the delegated listing marks a reminder block `reminder`.
- `index.js` is assembly only again: the `fhcxt` tool moves to `lib/tool.js` and the `agent/pre-step` hook to `lib/step.js` (`createStepHook`), leaving `index.js` with `name`, `apply` and the 24 re-exports. `createFhcxtTool` keeps its export and its contract.
- The status facet owns its pending edit: `state.status.awaitEdit(edit)` records an edit and `state.status.resolveEdit(size)` turns it into the `before -> after` line (or `{ text: null }` for a silent delegated fold), so the pre-step hook no longer mutates `state.status.edit` from outside and the "announced once, with its real size" invariant lives in `lib/state.js`.
- `tailHint` trims a block whose items carry no text from a run's endpoints: an in-flight assistant message (reasoning plus a tool call, no text) has nothing to summarize, so naming it as a fold endpoint produced a placeholder summary like `空块。` over a block the survey marks `empty`. Sitting between two foldable blocks it stays inside the span and is swallowed for free. `blockIsEmpty(items)` is the shared predicate, also used for the `empty` mark in `survey`, so the hint and the table agree by construction.
- Every snapshot kind now keeps only its newest copy: `planEdits` retires the earlier `skill-invocation` and `runtime-context` items as well as the earlier `agent-instructions` ones, so the copies that used to pile up are gone whether or not the model kept them. The newest skill invocation is retired too, leaving its name and one-line description (`skill: <name> — <first sentence under its heading>`, capped at 160 characters; a `<skill_resources>` block and markup lines are dropped), because a consumed skill's text is dead weight while which skill was loaded and what it was for is worth a line; the newest workspace instructions and runtime-context block stay whole, and nothing is retired until the newest copy of that kind has been read. An in-place rewrite of a snapshot being retired is skipped rather than committed twice on the same seq, and an auto-retired range now writes `[superseded snapshot retired: N messages]` and the summary `a superseded snapshot retired by the plugin` instead of claiming the model pruned it.
- A fold summary states the conclusions only: the `Next:` line is gone from the tool schema, the delegated prompt, `GLOSSARY.md` and `docs/learn/folding.md`. A note now carries what holds now, with the paths and commands it depends on and any work still open — no narration of what happened. `Next: none` notes were the most common thing the old shape produced, and a summary that restates a run is a block the next fold has to carry forward.
- `isUserUtterance` reads the host's `source.kind` stamp instead of a list of the plugin's own kinds: role `user`, not a reminder line, and `sourceKind` absent or `'user'`. The old test enumerated `freehand-prune`/`freehand-edit`/`fhcxt-reminder`, so every injected snapshot defaulted to untouchable — three `AGENTS.md` copies (64.5% of the pre-compression surface), a `skill_content` block and a `runtime-context` block were kept verbatim forever and the foldable surface was mostly not conversation. An injected snapshot is editable history now; a new kind cannot become untouchable by omission again.
- A superseded workspace-instructions snapshot is retired by `planEdits` instead of by a prompt rule: every `agent-instructions` item except the last is folded into a range of its own, whether or not the model kept it, because the host re-sends the whole document and an old copy can never be needed again. Nothing is retired until the snapshot in force is inside `knownSeqs`. New export `instructionAuthority(view)` names that snapshot; the plan validator, the delegated plan parser and the tool's `apply` entry refuse a span or an in-place rewrite covering it, `tailHint` splits its runs around it, and `survey` and the delegated listing mark its block `instructions`. An auto-retired range is written with `source.kind: 'freehand-collapse'`, so the plugin's housekeeping stays distinguishable from a fold the model asked for (`freehand-prune`).

- An existing summary is editable history again: the delegated prompt used to say `existing summaries, also stay`, so every run whose blocks were all folded kept one summary forever — one per run, including the ones that only said `Next: none` or named a path that no longer exists. A plan may now fold a summary into a newer one and carry its conclusions forward, and `docs/learn/folding.md` states the same rule.
- The delegated prompt states its rules in full and names no document outside the package: the line pointing at `docs/curation-rules.md` and the `R1`–`R5` labels are gone, replaced by the rule text they stood for. The refusal wording lost its `(R1)` too, so a model that never sees that file is not told to consult it. The auxiliary model reads neither this package's docs nor the main model's tool schema, which is why the rules stay in the prompt rather than moving into the schema.
- The reminder line is wrapped in `<fhcxt-reminder>` / `</fhcxt-reminder>` on their own lines. It is injected as a `user` turn, and the surface renders role and text alone — `source.kind === "fhcxt-reminder"` is visible only to a host-side reader — so an untagged line was read as something the user had typed and ranked above the system prompt, and the plugin's "fold now" came back quoted as a user requirement. `isReminderItem` skips an optional leading tag, so untagged lines on older surfaces stay reminder lines; the delegation trigger matches the tag instead of the bare head. Costs two lines on the steps that speak and nothing on the steps that stay silent.
- The reminder line names the call and the trigger only — `over budget` without its size, `growth only: +N`, the delegation note, the status line — because the size, the aim and the `hint:` fold spans now live in `survey`: it prints `context=<size> aim=<target>` beside `request=` and already ended with the spans, so printing them on every curating step was a second copy of the table the persona reads next. `curateReason` still returns the aim and `tailHint` is unchanged; the fold ranges now come from `survey` alone, and a compression the user asked for loses nothing.
- The `folds` schema is one description and nothing else: the per-entry `prefixItems` block is gone — its `first block` / `last block` labels disagreed with `fromBlock` / `toBlock`, and its `summary` description restated `Next:` plus process advice — and `action` no longer repeats its `enum`. The entry shape, the writing method and the one-apply rule live in one place. `apply` already refuses any entry that is not exactly three elements, so nothing legal is rejected; the removed caps also read as a fold-count limit, which cost extra `apply` calls, each a fresh cache break for everything below its first folded block.
- Defaults: `curateAtContext` is `128000` and `curateRepeatSteps` is `5`, so a fresh mount fires `over budget:` without any config and re-issues a standing, unheeded line after five reminder steps. `0` still disables either trigger; `cordis.patch.yml` and `docs/quick-start/index.md` state the same number instead of the old `64000`.
- `docs/adr/` records the four decisions the package had only in prose: a commit is a durable surface replacement (0001), folds resolve by block position (0002), every entry point commits through one `adopt()` seam (0003), and the reminder line is written as an instruction (0004).
- The word `notice` is gone from the docs, the code and the package metadata: `docs/reference/*`, `docs/learn/*`, the module comments, the tool description, `package.json` and `locale/en.json` say **reminder line**, the name the config field, the state facet and `isReminderItem` already use. `GLOSSARY.md` lists `notice` under _Avoid_. Breaking for importers: the exported head constant is `REMINDER_HEAD` (`NOTICE_HEAD` is gone) and the plugin's own items carry `source.form: 'reminder'` instead of `'notice'`; the value of the head and the matching regex are unchanged, so reminder lines already on old surfaces stay recognised.
- `GLOSSARY.md` states the vocabulary the docs and the refusals were already using in two words each: **Fold range** vs **Span**, **Summary** vs **Note**, **Reminder line** vs notice, and **Budget** vs "the line". No behaviour changes.
- `meter` is renamed to `reminder` throughout: the module (`lib/reminder.js`), the renderer (`reminderText`), the predicate (`isReminderItem`), the regex (`REMINDER_LINE`), the state facet (`state.reminder`), the block field (`blockRanges` returns `{start, end, reminder}`), the survey marks (` reminder`, `reminders=N`) and the config field (`reminder`, breaking: `meter` is no longer read). "Meter" named the line after the measurement it carries, which is not what it is — a user-role message the plugin re-injects each step — and the host's own `ctx.tokenMeter` kept the word ambiguous. Docs renamed with it: `docs/learn/the-reminder-line.md`, `docs/reference/reminderText.md`, `docs/reference/isReminderItem.md`.
- `survey` prints the `hint:` fold spans as its last line, so a compression the user asked for — which arrives with no meter notice — carries the same ranges the notice does. The model no longer derives the runs from the table on that path, and the tool description says the field is where the fold ranges come from.
- The tool description and the `folds` description name the notice's `hint:` spans as the fold ranges: one entry per span, in the listed order, each starting at the `#a` it names, with the last one ending where the current step begins. `tailHint` already splits at user messages and trims meter blocks, so every span it prints is a legal run; the model was re-deriving those boundaries from the survey table and checking its own arithmetic before applying.
- The `summary` slot's writing method (`Next:` then the conclusion, written once straight into the field) sits in the `folds` description, where a caller reads the entry shape: the per-fold summary was the thinking cost — with a fold per user-message segment the model drafted and re-read each one — and the schema is where a caller reads the shape, so the hint costs no extra prompt line.
- A successful `apply` no longer appends `Notes:`. `planEdits` returns `{ edits, ranges, adds }` and the
  advisory array is gone: a summary that misses a `Next:` line or names a body path outside the fold is
  written as asked, because reporting it spent output restating what the prompt already requested, and a
  plan that commits nothing is refused with `the plan changed nothing` instead. The refusals themselves
  are unchanged and still name the reason.
- `validateSummary` is removed with its `docs/reference/validateSummary.md` page, so `index.js` re-exports
  22 public names. `planEdits` no longer takes `workspace`, which only existed for that check.
- `survey` no longer conflates a real user message with the plugin's own user-role history: a block
  that is one fold note or prune is marked ` note`, a real utterance ` user`, a block with no text
  ` empty`, and the meter count reads `not foldable` instead of `drop`. A fold note that looked like a
  message would read as evidence the model is not allowed to fold, which is the opposite of what R1 says.
- `survey` prints 42% less: a 52-block surface went from 3551 to 2065 characters. The preview is the
  table's only variable cost — 50 characters per block were 3311 of those 3551 — so the default is 24
  (role and size already sit on the line, identity sits at the head). `big:` is gone: it re-sorted
  sizes and block numbers the table already prints. The `user:` and `note:` listings are gone with it,
  replaced by a ` user` / ` note` mark on the block line, and the meter count moved onto the `items=`
  line. `renderSurvey` drops its unused `top` parameter.
- A stale `apply` refuses with the shift, not just the table size: the refusal now carries
  `#a-#b moved up by b-a` for every span the last commit shortened (`state.foldedTable` keeps the spans
  and the table size instead of a boolean). The retry was already told the new size but not which
  numbers moved, so it still had to spend a survey — two more blocks — to learn them.
- `validateSummary`'s missing-line note drops its duplicated prefix: `Notes:` now reads
  `summary: no \`Next:\` line (R3): future work`instead of`summary: summary needs a …`.
- The `recall` truncation marker names both arguments: `{seq}` for one item and `{fold}` for a whole
  fold. Listing folds prints `fold N: seqs A-B`, which made `{seq}` alone the wrong hint for a caller
  that wanted the whole fold.

- A fold summary is now `Next: <remaining work>` followed by the conclusion, with paths and commands inline. The old three-part shape (`open:` / `next:` / conclusion) is gone: `open:` was optional, ambiguous about whether it meant files or open questions, and forced a second parser. `validateSummary` checks only that a `Next:` line exists (case-insensitive) and that body paths are in the folded text or on disk; commands no longer have a separate field. The delegated prompt and the `summary` schema description ask for the two-part shape.
- `fhcxt`'s `folds` schema is a three-element tuple `[fromBlock, toBlock, summary]` instead of an object with `from`/`to`/`summary` keys. The tool does the same work with less schema to read, and every fold in one `apply` call stays a single rule in the parameter description. Delegated-plan JSON is unchanged: `parseCurationPlan` still consumes the object shape the auxiliary prompt requests.
- `docs/agents/` records the per-repo configuration the engineering skills assume: GitHub issues in `lsadls/dsh-freehand-context` as the tracker (external PRs are not a triage surface), the five canonical triage labels with their default strings — `needs-triage`, `needs-info`, `ready-for-agent` and `ready-for-human` were created on the repo, `wontfix` already existed — and a single-context domain layout whose `GLOSSARY.md` and `docs/adr/` are created lazily. The untracked `AGENTS.md` gains the `## Agent skills` block that points at them.
- Repository hygiene: a complete `.gitignore` now covers dependencies, the generated husky hook dir (`.husky/_`), the local context mirror (`.fhcxt/`), logs, caches and test output, pack artifacts, local env files and editor/OS noise; `package-lock.json` stays tracked. History was restarted from a fresh `git init -b main`, so no reachable commit predates it. The local, untracked `AGENTS.md` records that `.husky/_` is generated, which makes `npm run prepare` mandatory after a clone or a re-init — without it `core.hooksPath` points at an empty dir and commits skip every check.
- The context mirror defaults to `~/.dsh/fhcxt/<sessionId>/context.json` instead of `<workspace>/.fhcxt/<sessionId>/context.json`: every project needed its own `.gitignore`/`.prettierignore` entry, and `git clean` or deleting the checkout took the mirror with it. `resolveContextPath` expands a leading `~`; a relative `file` still resolves against the session working directory, so the old location remains one config line away. New export `resolveContextPath` with a reference page.
- Docs cleanup against the three-section site: `docs/DETAIL.md`, `docs/how-it-works.md` and `docs/social-preview.png` are gone. Both documents described the larger fork's preset (a persona prompt with `complete: true`, one shell tool, `images` via `attachments`, `suppressRepeatReminder`, a `prices` config column, three test suites) — none of which exists in this package, and the changelog had already recorded their removal once. Facts that were still true have a home: the atomic-refusal rule and the accepted unchanged `{seq}` entry now sit in `docs/learn/edits-are-resolved-by-position-not-by-arithmetic.md`, `recall` in `docs/learn/the-fhcxt-tool.md`; the untagged JS block in `docs/learn/why-the-file-cannot-be-the-request.md` is marked as a sketch. Every Reference entry links to at least one Learn concept, and `docs/learn/the-meter-line.md`'s heading matches its concept name.
- A refusal is announced once, not re-injected every step. `meterText` printed `fhcxt status:` whenever `statusFresh` was set, and each repeated attempt at the same bad edit set it again, so the same line rode the notice for as many steps as the model kept retrying. Refusal statuses (`context edit not applied:` / `curate delegation rejected the plan:`) are now suppressed while unchanged in `state.lastRefusal`; `write()` clears it, so a refusal after a real edit, a different refusal, and every applied status print as before.
- An unchanged `{seq}` entry for an item the model never read no longer refuses the whole file edit. The keep branch of `planEdits` rejected such an id with "added after you last read this file; re-read it", but `state.blocked = raw` stops the mirror from ever being rewritten, so the file told to be re-read never lists that id and each attempt produced the same refusal again. Keeping an unseen id is a no-op (the `dropped` filter only counts known ids), so it is accepted; rewriting that item's text or naming it as a `replaces` endpoint is still refused, now naming `fhcxt survey` as the id source, and `HOW_TO_EDIT` says the same instead of recommending a re-read.
- Pre-commit automation: `lint-staged` runs Prettier over staged files, then `npm run check` and `npm test`. Prettier is configured to the existing style (single quotes, no semicolons, width 120).
- `survey` and the file mirror now price the items they print. `breakdownOf` read `read.contextBreakdown` while `getProjections` returns `{asOfSeq, values, meta}`, so the split was `null` on every step: `fixed=` never printed and `foldNeed` subtracted nothing. The split is read through `values.contextBreakdown` by an exported `contextBreakdown(session, projections)`. `survey` rebuilt its view without the measured prices, so `tok=`, the role split, `big:` and the block table stayed `itemTokens` estimates, and `usage.items` summed the same estimates; new `pricedToken` / `withPrices` price all three readers from `state.measurementNodes`. Three tests cover the envelope unwrap, the `fixed=` line and node-priced survey figures. "Route-priced" in the `estimate` and `tokensOf` comments now says what it means: projection nodes carry routed prices, text nodes may be heuristic.
- The notice carries only what the survey cannot reproduce: `Use fhcxt | over budget: N; aim: N | hint:#a-#b (Xk re-sent)`. Three fields are gone — the threshold in `over budget:` (a model acts on the size, not on the line it is being compared to), the foldable-size field, and the `big:` ranking. The last two repeated the `fhcxt survey` table the persona makes the next step, so they were paid on every curating step for a second copy of data one call away; `biggestBlocks` had no other caller and is deleted. `fold:` is renamed `hint:` because it states the cache cost, and cache is the hint while the aim is the instruction. `growth only:` loses its threshold for the same reason.
- `METER_LINE` matches `Use fhcxt` without the colon. The regex was anchored on `^Use fhcxt: `, which the notice head never was, so every notice line counted as surface evidence in `curateHints`, `tailHint` and the block map — the two-token blocks the old `big:` field reported were mostly earlier notices. The delegation check had the same anchor (`startsWith('Use fhcxt:')`), so `curateDelegation` never fired; both now match the head the notice actually writes. New test pins the head and the near-miss (`Use fhcxtual` is not a notice).
- The surface is now sized in the provider's unit, not in a density heuristic. Every tool call's name and arguments are part of the request but were absent from `item.text` (`textOf` keeps text blocks), so the estimate read ~1.4x smaller than the provider's own count — a session measured 34k against a 53k request, and the difference was read as immovable overhead that was really this error. New export `itemTokens` prices text plus tool-call arguments; when the session has been measured, every figure the model reads (`big:`, `fold:`, `N tok in M items`, the survey table) uses `ctx.tokenMeter.measure().nodes` instead, and `itemTokens` is only the fallback. New reference page `docs/reference/itemTokens.md`.
- The immovable part is read from the harness instead of subtracted. `ctx.sessionProjections.getProjections(session, ['contextBreakdown'])` gives `systemTokens`, `toolsTokens` and `messageTokens` directly; `survey` prints `fixed=system … + tools …` from it. Without the split the only way to size system + tools was the provider total minus an estimate, and that difference absorbed the estimate's error.
- `tailHint` starts where the aim is reachable. It used to start at the earliest of the three biggest tool blocks — the cheapest shape to cache — which on a surface whose head is many small blocks proposed `#44-#223` and left a 53k request against a 23k aim; the model did exactly what the line said and was still over budget. The start is now the shortest suffix that removes `need` (aim minus the immovable part, from `meterText`), falling back to `#1` when no suffix can, and `(… re-sent)` stays as the cache hint. `tailHint(view, need)` replaces `tailHint(view, limit)`; two new tests pin the aim-driven start and the `#1` fallback.
- The notice is an instruction, not a status line: `Use fhcxt survey then apply` followed by the data — the trigger and aim, the foldable size, the biggest blocks, the fold shape. `CURATE NOW` / `CURATE status:` are gone (`fhcxt status:` replaces the latter). A user turn that names a tool is obeyed; a "reminder" reads as housekeeping and gets ignored — the old line was ignored for a dozen consecutive steps in the session that produced this change. The notice names no arguments (the tool schema is resident and carries them) and no path (the tool reads the session it is called from), and the once-per-session explanation is gone with them.
- `recall` reads the original texts from the session log instead of a self-maintained archive. `archiveFolds`, `foldedRuns`, `recallDir` and the `.fhcxt/<session>/recall/*.md` files are gone: a fold already leaves a `surfaceOp {op:'replace'}` event with its `sourceEventSeqs` in the log, so a second copy duplicated the original. The fold index scans `session.readEvents(0, session.seq)` and is cached on `state` by `session.seq`. `recall` with no arguments lists folds newest first (`fold N: seqs A-B (n items, X tok)`), `{fold}` returns every original item headed `## seq N [role]`, and `{seq}` returns one item's text — refused with the fold listing unless the seq is in some fold's `sourceEventSeqs`. `from`/`to` are removed from the schema. Original items are rendered by the same `itemOf` helper as surface items.
- Stale comments and docs corrected after the log-backed `recall` and notice-line changes: the file header, `meter`, `curateAtContext`, `curateRepeatSteps`, `curateAimRatio`, `curateReason` and `meterText` comments no longer say a meter line is appended every step or that the notice prints a path; `docs/reference/config.md` matches the aim cap and growth-only baseline; both READMEs and both locales list the `recall` action.
- New `recallMaxChars` config (default `8000`; `0` uncapped) and per-call `maxChars` override; `recall` output past the cap is cut with an explicit `[recall truncated: N more characters; …]` marker instead of being silently shortened. A non-integer or negative `maxChars`/`recallMaxChars` is refused.

- `cordis.patch.yml` inserts the plugin entry instead of shipping `[]`: installing the package now mounts it (`curateAtContext: 64000`, `curateAimRatio: 0.125`, everything else at its default) without a hand-written `insert:` in the profile. The entry lands at the profile's root and carries no preset, persona or tool face. `docs/quick-start/index.md` and both READMEs describe overriding it by id (whole-key `config`) or `disabled: true`-ing it to mount a preset-scoped copy.
- `icon.svg` removed: it was upstream's asset, byte-identical to `dsh-freehand`'s, and this package has no icon of its own. `exports["./icon"]` and the `files` entry go with it.
- `author` is `Ayaneo`, with `Zhang Chen` kept under `contributors`; both READMEs gain a Provenance section naming `overboming/dsh-freehand` (MIT) as the source of the rewritten `index.js` and Microsoft Research's FreeHand as the idea behind both. `description` now says "a notice line when curation is due" instead of the removed per-call meter.

- `engines.dsh` widened from `<0.3.0` to `<0.4.0`, `repository`/`homepage`/`bugs` moved to `dsh-freehand-context`, and the version set to `0.2.0` for the rename and the `fhcxt` tool, both breaking under SemVer.
- `README.md` and `README.zh-CN.md` restored for the current package — purpose, install, mount, configuration, docs links — since `locale`'s `meta.detail` is gone and the bundle's detail page falls back to the README.
- Both locales describe what the package does now: it registers the `fhcxt` tool, and the notice line appears only on a step that must curate or that reports a status. `docs/quick-start/index.md` and `docs/learn/the-meter-line.md` show that line instead of the removed per-step meter, and `docs/reference/config.md` restates `meter`.

- Refuse an unknown `action` instead of running `apply`: a misspelled value fell through and folded whatever `folds` carried, so a typo silently rewrote the history it meant to inspect. `pruneAt` must now be an integer — a non-integer value used to fall back to the default 200 and prune results the caller never meant to prune while still replying `applied`. `survey` with `folds` still ignores them but now says so. Covers three new cases in `test/fhcxt.test.js`.
- Tool description plus parameter docs cut from 3075 to 1199 characters (~770 to ~300 tokens, resident on every request; `description` alone 2413 to 507, parameters written at the density of a `dsh.json` entry). The operational contract stays: block line format, meter blocks unusable as endpoints, non-overlapping folds, the three-part summary, the cache-breakpoint shape, integer `pruneAt`, and the refusal wording. Cut the parts that `docs/curation-rules.md` states in full.

- Summary format gains an optional `progress:` line (mandatory while a task is unfinished) listing done / todo / files touched this round. `validateSummary` excludes it from the verbatim body check: it records progress, not source text. Without it a fold leaves the model unable to tell which files already changed, so it re-reads them to find out — one to three wasted steps per fold. Only the first `progress:` line is a field; repeats are body text and get the verbatim check, so prose starting with `progress:` cannot bypass the anti-fabrication rule.

### Added

- `lib/` splits the plugin along its seams: `surface`, `plan`, `prompt`, `recall`, `meter`, `options`,
  `state`, `mirror`, `curation`, `delegate`, `survey`. `index.js` keeps only assembly (`name`, the tool
  description, `createFhcxtTool`, `apply`) and re-exports the same 23 public names.
  `createCuration({ options, debug, write, estimate }) → { adopt }` is the one commit path for the file
  watcher, `fhcxt apply`, and the delegated plan; `createDelegate({ options, debug, llmOf, adopt }) →
{ curate }`, `createMirror({ debug }) → { write }`, and `createState({ path, workspace, tokenMeter,
sessionProjections, seq })` are its neighbours. `package.json` ships `lib/` and `npm run check`
  syntax-checks every module.
- `test/fhcxt.test.js` covers the commit path through `adopt()` (`adopt commits a fold through the
same seam a file edit uses`). That path had no test and exposed two bugs now fixed: `planEdits` was
  called with an object while still declared positional, and `lib/plan.js` used `randomUUID` without
  importing it.

- `docs/quick-start/`, `docs/learn/` and `docs/reference/`, one directory per section and one file per concept or export: install and mount, the nine concepts in the order they depend on each other, then the configuration fields, the tool's parameters, and one file per public export. Packed by the `docs/` entry in `files`.

- The `fhcxt` tool (`action: survey | apply`), which replaces the `scripts/curate.py` shell workflow: `survey` prints the size summary and the block table, `apply` takes `folds: [{from, to, summary}]` with integer block numbers and commits every run in one write (`origin: 'tool'`, so no file round-trip). Registered from the plugin itself, so a fold costs one tool call instead of a shell command plus a file edit.
- `test/fhcxt.test.js` — 21 cases over the block table, the fold shape, the plan validator (empty user message, unknown/repeated seq, backwards span, a span separating a call from its result, `[pruned]` on a dropped result), the advisory summary check, and the tool entry point (integer/range/meter/empty-summary refusals, `pruneTools`).
- A `user` message can no longer be emptied into `[pruned]`: emptying a tool result is a prune, emptying an instruction deletes a command, so that one edit is refused.
- Summary contract (R3): `validateSummary()` requires a `next:` line and an optional `open:` line of pointers (paths or commands the agent ran). An `open:` command must appear verbatim in the folded text; an `open:` path is a retrieval pointer and is not checked. `open:` is optional because a pure-cleanup fold has nothing to point back at, and demanding one item makes the model invent a path. `next:` is exempt; numbers are not checked. Neither the item count nor the length is capped: the model cannot tell 4 items from 3, and every cap only adds a `refused:` face, which is the most expensive failure. Length stays a prompt target (`summaryTiersText()`).
- `recover:` on the `CURATE NOW` line: the `dsh-session` extraction command and the `[seq]` lookup, so a wrong fold is one cheap read away.

### Removed

- `docs/DETAIL.md`, `docs/how-it-works.md` and `docs/social-preview.png`, and `meta.detail` from both locales. They were inherited from a larger fork and had drifted from this package: a long document where the bundle contract wants one image line, links to `docs/curation-rules.md` that live outside the package, "no offline test suite" beside a suite of 46 cases, and "needs a DSH restart" for a linked source directory HMR replaces. With no preview to ship, `meta.detail` is omitted and the bundle falls back to its README, as the contract prescribes.

### Changed

- The `fhcxt` description opens with `Context compression is entirely your responsibility.` so the tool
  states that compression is the model's responsibility before it names the notice that calls for it.
- The meter notice now opens with `use fhcxt to compress now` instead of `Use fhcxt`; the
  delegation trigger matches the same `NOTICE_HEAD` constant, and `isMeterItem` still recognises old
  `Use fhcxt` surfaces.
- The meter hint is `hint:#a-#b` without the `(Xk re-sent)` figure. The span is the instruction; the
  cache figure was a second number the model had to reconcile with the survey, and it did not change
  which blocks to fold.
- `validateSummary` no longer checks an `open:` path against the disk. A pointer to a file outside the
  folded span produced `Notes: summary: \`open:\` path does not exist: …`on an otherwise applied
fold;`open:`is a retrieval pointer, so its existence is not evidence about the fold. Body paths
and`open:` commands are still checked verbatim.
- Six exports now take one options object instead of positional arguments: `planEdits({ view, document,
knownSeqs, workspace })`, `meterText({ state, options, reuse })`, `renderSurvey({ session, state,
options, preview, top })`, `curateReason({ contextTokens, baselineTokens, curate, naggedAt,
naggedStep, step })`, `pricedToken(item, meter)`, and `withPrices(items, meter)`. `planEdits` no
  longer accepts an unused `options` argument or defaults `workspace` to `process.cwd()`.
- Session state is grouped into `surface`, `meter`, and `status` instead of 30+ flat fields.
  `status.set()`, `status.line()`, `status.endStep()`, and `status.reset()` own the status-line
  lifecycle, including the once-per-refusal rule. `estimate()` now returns `{ contextTokens, nodes,
breakdown }` without writing; `record(state, measurement)` adopts it.
- R3's summary checks are **advisory**: a summary whose `open:` command is not verbatim in the folded span, or that names a body path neither in the span nor on disk, is still written, and the mismatch comes back as `Notes:` on the same `applied:` status. Refusing cost the model a full re-send of the summary plus another round, and output is the most expensive thing in the request (4x uncached input); every one of these checks is a heuristic that misfires on prose (a bare `dsh.json` in a conclusion line, a path quoted from an earlier block), so a wrong guess must not cost a round. `next:` missing is a note too.
- `survey`'s first line names the block count next to the item count (`items=N blocks=M tok=…`): `items=` excludes meter lines while block numbers include them, so a model reading `items=` as the block count folded one block too far and paid a refusal. The tool path's `applied:` line also carries `cacheTailNote`, and its folds echo `fromBlock`/`toBlock` like the delegated plan does.
- `#end` now means the last **foldable** block — only trailing meter lines are skipped — in both `tailHint` and `scripts/curate.py`; the block map marks meter blocks and `biggestBlocks` skips them.

### Fixed

- The split left `state.meter.tokens` a number while `meterText` and the pre-step arithmetic
  still read `.contextTokens` from it. Every step produced `NaN`, so no trigger fired and the notice
  stopped being injected after the restart. `record` now also stores the `estimated` flag that
  suppresses a heuristic measurement, and a regression test pins the number shape and the firing
  notice.
- `planEdits` read a `{seq}` entry with no `text` as an emptied item, so every fold that spanned a user turn was refused with `item N is a user message; it cannot be emptied (R1)`. That is exactly the shape `foldsToItems` emits for every item outside the folded runs, so the `apply` action could not fold across the user's own messages at all. A missing `text` now means "keep this item as it is".
- `apply` accepted a ` meter` block as a fold endpoint. A meter line is re-injected every step, so the fold reported `applied:` while the tokens stayed and the next step put an identical block back; the retry then resolved its numbers against a table that had grown. Endpoints on a meter block are refused. Every `apply` refusal now also names the table's size (`N blocks, M of them meter lines`), because the retry cannot afford a survey round trip to learn it — that survey is itself two new blocks.
- `pairingProblem` required every tool call left on the surface to have its result, but the newest assistant item is the call the current turn is executing: its result is appended only after the tool returns, so **every fold made from inside a tool call was refused** with `item N calls the tool "…" whose result you removed`. The fold that answers a `CURATE NOW` is always such a call, which is why compressing took many steps. The last item's unfinished call is now allowed; a span that _covers_ it is still refused, by `rangePairingProblem`, because the result would then be appended to a surface without its call.
- Overlapping `folds` were silently half-applied: `foldsToItems` indexes by `start`, so the second run's head vanished while the status still said `applied`. Overlaps are now refused with both block ranges named.
- `pruneTools` could not be used on its own: an empty `folds` array was refused, so pruning large tool results always required inventing a fold. It is now a standalone action, and `pruneAt < 1` is refused instead of pruning everything.
- `pairingProblem`'s allowance for an unfinished call keyed on the _last_ item, but a meter line is appended after the call it belongs to, so the executing call was not last and the fold was refused again. It now keys on the last **assistant** item.
- `tailHint` summed only the foldable blocks, so the `(Xk re-sent)` figure omitted the meter lines inside the folded prefix — the ones cache matching also re-sends. A surface with a dozen meters under-reported by ~700 tokens, which is exactly the number the model acts on.
- `scripts/curate.py` kept a dangling comment from the removed `--keep-user` user-message refusal, and `docs/curation-rules.md` / `docs/token-budget.md` still described the deleted floor and the old `protected_seqs()` semantics; both corrected.

### Removed

- `scripts/curate.py`, `docs/curation-rules.md`'s script-side validator, and every `--span`/`--summary`/`--file`/`--keep-user`/`--drop-meter` flag with it. The block table, the fold arithmetic, and the R1–R8 checks now live in one place (the plugin); the package and directory are renamed `dsh-freehand-context`, and the mirror is `.fhcxt/<sessionId>/context.json`.
- The protected tail. `PROTECTED_TAIL`, `protectedSeqs()`, `protectedTokens()`, the `floor` in `curateReason`, and the shrink-on-protected-span branch of `apply` are gone, together with `SUMMARY_MAX_OPEN` and `SUMMARY_ITEM_MAX`. A rule that refuses a span by position pushes the model into folding older evidence it still needs, and a hard cap on a summary buys only re-sends until the same text fits. Keeping recent work is a judgement about content (R3/R4), not about block order.
- `tailHint`'s number is `(Xk re-sent)` and counts the retained tail below the fold, not just the span.
- `curationPrompt` defers to `docs/curation-rules.md` instead of restating the rules, and asks for the three-part summary. `curateDelegationSummaryChars` 400 → 600.
- The meter now reports the **fold shape** next to the fold size: `fold:#a-#b (Xk re-sent)`, with `#a` the earliest of the three biggest tool-bearing blocks and `#b` the last foldable block (`tailHint`). The end is a literal number rather than `#end` because working an endpoint out by hand is the one arithmetic that still fails after a fold. A block with no tool result never anchors the hint (folding a user instruction is what the keep rule forbids), and when every big block sits in the last three the hint is omitted rather than pointing at a span that breaks that rule. Prompt cache is matched by prefix, so folding `#a` re-sends everything below it uncached; a suffix fold costs only its summary, an early fold plus a long retained tail pays the tail once and keeps it. The delegated prompt states the same rule as two allowed shapes (`index.js:313`), and a delegated `CURATE status` names what the plan left below its last fold (`cacheTailNote`, `index.js:251`, used at `:1339`).
- `curateReason()` returns an `aim` as well as a trigger (`index.js:812`): when the absolute line fires, `min(current surface × curateAimRatio, half the line)` — the new `curateAimRatio` defaults to `0.125`, because a span folded into a summary keeps its conclusions and paths (measured: 128k → 16k reads as well as 128k → 100k) while a shallow fold returns over the line next step and pays a second cache break; when only growth fires, the last edit's baseline. A surface told `>= 100k` came back at 100k — the same problem one step later — so the meter prints `aim: fold to <= 16k` (`:937`) and the fold criteria say "fold by default, keep as the exception".

### Removed

- **The preset is gone; this package is now only the context half of Freehand.** The `preset-freehand`
  entry, its `dsh-persona` registration with `complete: true`, and every tool-surface decision moved
  out: the persona and the tool face belong to the mounting profile, and a fork that also shipped a
  preset forced a second set of decisions on top of the profile's own. `cordis.patch.yml` is now an
  empty patch, so mounting the package adds no plugin entry.
- Multimodal admission: `richBlocks`, `imageBlocks`, `detectImageMediaType`, `loadImageRefs`,
  `buildMessageContent`, `binaryTextProblem`, `admitPlanImages`, the `images` edit key, the
  `maxImageBytes`/`maxBase64TextChars` limits and the base64 refusal. Edits are text only.
- Cost reporting: `config.prices`, `prices.currency`, the meter's cost column, and the host
  `usage.costUsd` fallback. DSH `0.2.x` keeps no universal price table and a per-row table is one
  more value that goes stale silently.
- The `tools/post-execute` hook that filtered `repeat-tool-reminder` (`suppressRepeatReminder`): the
  reminder is the profile's to configure, and silently suppressing a host injection from a context
  plugin was the wrong owner.
- The one-shell restriction (`ctx.tools.restrict({ allow: ['bash'] })` on `agent/status`, plus
  `singleTool`/`keepTools`), git exclusion (`gitExclude`, `.git/info/exclude` writes), and the
  `agent/status` hook that carried both.
- `inject` export, `maxBase64TextChars`, the offline test suites (`test/*.mjs` and the `test` script):
  they tested the removed halves. Verification is a live session plus `--dump-config` stderr.
- `tailHint(view)` names the whole foldable span, `#1` through the last non-meter block, instead of the shortest suffix that reaches `aim`. Context is a summary chain: a block no fold swallowed stays in the request and is re-sent every step, so a suffix that only reaches the aim keeps the oldest evidence and buys one more meter line — the model did what the line said and was still over budget. `need` is gone from the signature and `foldNeed` is deleted; `(Xk re-sent)` still counts everything from the fold's start down, meter lines included. Tests pin the `#1` start and the absence of the old `#3-#3` suffix.
- `pruneTools` and `pruneAt` are gone from the `fhcxt` tool, and nothing replaces them: compression is the model writing a fold summary, not a threshold shortening results it chose to keep. A kept tool result is a decision, and an automatic prune would be a second, unaudited edit path beside the fold — it also could not be undone, since `recall` reaches fold originals only. A result dropped _inside_ a fold is still replaced by `[pruned]` through `planEdits`. `apply` with an empty `folds` is refused with `folds is empty, so the call would change nothing`, and `survey` now says only that `folds` is ignored.
- `AGENTS.md`'s `## Docs Index` lists every page path instead of the Learn and Reference index pages: one line per file with its read trigger, so an agent opens the page it needs without a navigation hop. `docs/quick-start/index.md` stays, being the only quick-start page; the Learn and Reference navigation pages remain the site's own entry points and are still linked from every page.
- `cacheTailNote`'s note reads `; tail #a-#b (Xk) pre-filled uncached once after the edit` instead of
  `; cache break leaves #a-#b (Xk) re-sent uncached`. `re-sent` said the live tail — the step's own
  meter line, the `survey` that produced the plan, the `apply` call itself — was sent twice, and
  `leaves` said the fold had left junk behind. Those blocks are the compression step in progress; the
  only cost is their one uncached prefill, because the edit rewrites the cached prefix.

## [0.1.2] — 2026-12-03

Aligned the model-facing guidance with upstream Freehand after a sentence-by-sentence comparison
against `microsoft/FreeHand/src/freehand/prompt.md` and Appendix B of arXiv:2612.02442.

### Changed

- The context file path now appears on **every** meter line instead of only on `step === 1`. Upstream names `transcript.json` inside the system prompt, so every model call sees the affordance; in DSH one turn is one user input and can run a hundred steps, so a path mentioned once per turn was effectively gone for the rest of the task.
- The prompt and the preset description say "after every model call" instead of "after every turn". Upstream's _turn_ is one model call plus its tool runs (it increments `turn` right before `call_model()` and appends the footer after the tool results), which is a DSH _step_; the behaviour already matched, only the vocabulary did not.
- The prompt now names the file's location directly (`.freehand/<session id>/context.json`) and folds "reorder a section" into the listed `"replaces"` operation. No rule for _when_ to curate was added: upstream activation scales with the model-call count on its own, with no prompt rules on when to prune, and this port keeps that silence.

### Added

- `prices.currency` labels the meter's cost column, because a provider table may not be in dollars (host-reported `usage.costUsd` stays `$`).
- The preset now configures DeepSeek's published **peak**-hour prices for `deepseek-flash` (`¥2` uncached input, `¥0.04` cache read, `¥8` output per million tokens; `cacheWrite` at the cache-read price, as DeepSeek bills no separate cache-write; off-peak is exactly half), so the footer carries the money signal upstream's footer always had.
- Parity checks for the repeated path and the currency label (`test/parity.mjs`).

## [0.1.1] — 2026-12-03

### Added

- Multimodal image viewing via `"images": ["path/to/image.png"]` on `user` and `replaces` items: validates local PNG/JPEG/WebP/GIF files (with `maxImageBytes`, default 10 MiB), admits them through the Host `attachments` service as native `{ type: 'image', attachment }` blocks, and mirrors `imageCount` alongside `hasImages`.
- Session-scoped context file isolation (`sessionScoped: true` by default, resolving to `.freehand/<sessionId>/context.json`, with `{sessionId}` template support and workspace-relative path display on step 1).
- `suppressRepeatReminder` option (default `true`) filtering Host-level `repeat-tool-reminder` injections on Freehand agents via `tools/post-execute`.
- Defensive consumption of host-reported per-step `usage.costUsd` / `totalCostUsd` / `cost` (with explicit `config.prices` taking precedence), plus a `pricing` hint in `context.json` when no dollar pricing is active.
- Offline parity test suite (`test/parity.mjs`).

### Fixed

- Separate `cacheReadTokens` and `cacheWriteTokens` accounting and billing (`config.prices.cacheWrite` now defaults to `input` instead of `cacheRead`).
- Honest `tools` status (`unrestricted (...)`) in `context.json` when `ensureOneTool()` fails all shell candidates.
- Explicit atomic refusal when existing `seq` items are reordered (guiding the model to use `"replaces": [startSeq, endSeq]`), and fixed `pos` sorting for `ranges` in `commitPlan()`.
- Avoid incrementing `state.edits` on no-op reformats (`committed === 0`).

## [0.1.0] — 2026-12-03

First public release: the Freehand preset for DeepSeek Harness, ported from
[arXiv:2612.02442](https://arxiv.org/abs/2612.02442).

### Added

- `freehand` agent preset: a ~225-word descriptive prompt registered with `complete: true`, one shell
  row (`tool-bash`, or `tool-pwsh` where bash is absent), and no compaction, planning, filesystem,
  search, goal, subagent, skill or web rows.
- The editable context mirror at `<workspace>/.freehand/context.json`: every surface item listed with
  its durable id, rewritten after each turn, adopted before the next model call.
- Three edit operations — rewrite an item's text, replace a contiguous span with one message, drop
  items — each committed as a durable surface replacement (`surfaceOp: 'replace'` with the exact
  `sourceEventSeqs` the span covers).
- Edit validation: span ids resolved by position on the current surface, ids the model never saw
  refused, tool calls and their results kept together inside a span, assistant replies not rewritable
  in place, tool results shortened rather than dropped, pasted base64 payloads refused, and every
  refusal atomic with the file left untouched.
- The per-turn meter line: turn and step, context tokens and share of the route window, growth since
  the last edit, cumulative input (cached) and output tokens, elapsed time, edit count and the last
  edit's effect, plus an optional dollar figure from `config.prices`.
- Per-agent tool restriction to the one shell this composition mounts, registered once per session,
  with a platform-aware shell allow list.
- Workspace isolation: `.freehand/` appended once to the repository's `.git/info/exclude`, following
  `gitdir:` and `commondir` for linked worktrees, never touching `.gitignore`.
- Offline test suites (`test/offline.mjs`, `test/features.mjs`) driving the plugin against a session
  stand-in with surface semantics matching `@deepseek-ai/dsh-session`.

[Unreleased]: https://github.com/lsadls/dsh-freehand-context/compare/v2.3.0...HEAD
[2.3.0]: https://github.com/lsadls/dsh-freehand-context/releases/tag/v2.3.0
[2.1.0]: https://github.com/lsadls/dsh-freehand-context/releases/tag/v2.1.0
[2.0.0]: https://github.com/lsadls/dsh-freehand-context/releases/tag/v2.0.0
[1.0.0]: https://github.com/lsadls/dsh-freehand-context/releases/tag/v1.0.0
[0.1.2]: https://github.com/lsadls/dsh-freehand-context/releases/tag/v0.1.2
[0.1.1]: https://github.com/lsadls/dsh-freehand-context/releases/tag/v0.1.1
[0.1.0]: https://github.com/lsadls/dsh-freehand-context/releases/tag/v0.1.0
