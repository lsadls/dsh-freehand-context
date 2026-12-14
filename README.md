# dsh-freehand-context

A DeepSeek Harness plugin that hands the model its own conversation as an **editable context file**,
and says one line when curation is due. It adds no persona and no prompt: the mounting profile keeps
both, and this package supplies the file, the notice, and the tool that edits it.

Port of the context-management half of Microsoft Research's
[FreeHand](https://github.com/microsoft/FreeHand) harness (arXiv:2612.02442), for DSH's surface model.

```text
Use fhcxt | over budget: 68,400; aim: 8,550 | hint:#1-#40 (57.1k re-sent)
```

## What it does

| Piece                  | Shape                                                                                                                                                                                                                                                               |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **The mirror**         | `~/.dsh/fhcxt/<sessionId>/context.json` — the messages that will be sent, in order, each with its durable id. The model edits it with any tool it likes.                                                                                                            |
| **The edit**           | committed as a durable surface replacement, the same operation DSH's own compaction uses, so it is replay-safe and visible in the conversation. Resolved by position, never by arithmetic; a span that would separate a tool call from its result is refused whole. |
| **The notice**         | one user-role line, on the steps that must curate or that report a status. Silent otherwise.                                                                                                                                                                        |
| **The tool**           | `fhcxt`, with `action: "survey"` (size summary and block table), `action: "apply"` (`folds`) and `action: "recall"` (fold originals from the session log), so a fold is one call instead of a shell command plus a file edit.                                       |
| **Delegated curation** | optional: on a firing, the plugin sends one auxiliary request that proposes fold ranges and validates them through the same path a file edit takes.                                                                                                                 |

Nothing here decides when to curate on the model's behalf beyond the thresholds you set; the plugin
prints the trigger, the target, the fold shape and the cost of the cache break, and the model chooses.

## Install

```bash
cd ~/.dsh/profiles/web            # the profile that will mount it
npm install dsh-freehand-context  # or: npm install link:/path/to/this/checkout
```

The bundle's `cordis.patch.yml` inserts one entry, so installing it is enough to get the file, the
notice and the tool:

```yaml
- insert:
    - id: freehand-context
      name: dsh-freehand-context
      config:
        curateAtContext: 64000
        curateAimRatio: 0.125
```

It carries no preset, no persona and no tool face — the mount site keeps its own prompt and tools.
To change the configuration, patch the entry by id from the profile's own layer; `config` is replaced
as a whole key, so restate every field you keep. To mount it inside one preset instead of every
agent, `disabled: true` that entry and `insert:` your own inside the preset. Every field is optional
and defaults to off or empty; see [Configuration](docs/reference/config.md).

Undo is the same tool: the original texts stay in the session log, and `fhcxt {action:"recall"}`
reads them back — a fold listing by default, one fold's items by `fold`, or one item by `seq`. No
archive files to maintain, no shell script, no log extractor to install.

## Requirements

| Package | DSH                   |
| ------- | --------------------- |
| `0.2.x` | `>=0.2.2-rc.5 <0.4.0` |
| Node    | `>=20`                |

## Docs

- [Quick start](docs/quick-start/index.md) — install, mount, check it runs.
- [Learn](docs/learn/index.md) — the surface and its mirror, why an edit becomes a surface
  replacement, position-resolved ids, the notice line, blocks, folding, the `fhcxt` tool, delegated
  curation, limits.
- [Reference](docs/reference/index.md) — every configuration field, the tool's parameters, every
  export.
- [CHANGELOG](CHANGELOG.md).

## Test

```bash
node --test test/
```

Offline: the suite covers the block table, the fold shape, the plan validator, the summary check, the
tool entry point, and the notice line.

## Provenance

Derived from [overboming/dsh-freehand](https://github.com/overboming/dsh-freehand) (MIT, © Zhang
Chen): this package rewrote its `index.js` around the `fhcxt` tool and dropped the Freehand preset it
used to insert — the `complete` persona, its own bash tools and the price table are not part of this
bundle. The idea underneath both is Microsoft Research's
[FreeHand](https://github.com/microsoft/FreeHand) (arXiv:2612.02442).

## License

MIT — see [LICENSE](LICENSE).

---

[简体中文](README.zh-CN.md)
