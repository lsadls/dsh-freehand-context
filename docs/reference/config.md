# Configuration

Passed as the plugin entry's `config`. Every field is optional.

| Field                       | Type    | Default                     | Effect                                                                                                                                                                                 |
| --------------------------- | ------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `debug`                     | boolean | `false`                     | Log the survey verdict, the delegated fold, and every file edit. A fold logs its whole plan, so expect volume.                                                                         |
| `file`                      | string  | `~/.dsh/fhcxt/context.json` | Mirror path. `~` expands to the home directory, a relative path resolves against the session working directory, and `{sessionId}` is replaced when present.                            |
| `sessionScoped`             | boolean | `true`                      | Isolate each session under `<dir>/<sessionId>/context.json`; a fork gets its own id and never shares a mirror.                                                                         |
| `survey`                    | boolean | `true`                      | Emit the survey line on a step that must curate or reports a status; `false` keeps the file and drops it. The old `reminder` key is still read.                                        |
| `maxItemChars`              | integer | `0`                         | Longest text one mirror item keeps; `0` keeps everything.                                                                                                                              |
| `recallMaxChars`            | integer | `8000`                      | Longest `recall` reply in characters before it is cut with an explicit marker; `0` is uncapped. A call's `maxChars` overrides it.                                                      |
| `curateAtContext`           | integer | `128000`                    | Context size in tokens at which the survey line fires; `0` disables the trigger.                                                                                                       |
| `curateSinceEdit`           | integer | `0`                         | Growth since the last edit that triggers the same line; `0` disables it.                                                                                                               |
| `curateRepeatSteps`         | integer | `5`                         | Survey steps after which a standing, unheeded `over budget:` fires again without growth; `0` re-issues only on growth.                                                                 |
| `curateAimRatio`            | number  | `0.125`                     | Target size for an `over budget:` firing as a fraction of the current surface, capped at half `curateAtContext`; a growth-only firing aims at the baseline.                            |
| `curateDelegation`          | boolean | `false`                     | Run the fold from the plugin instead of instructing the model: one auxiliary request per firing.                                                                                       |
| `curateDelegationProvider`  | string  | `''`                        | Route for the auxiliary call; empty disables the delegation.                                                                                                                           |
| `curateDelegationModel`     | string  | `''`                        | Model for the auxiliary call; empty disables the delegation.                                                                                                                           |
| `curateDelegationMaxTokens` | integer | `32000`                     | Output cap for the auxiliary call; reasoning is billed against it.                                                                                                                     |
| `curateDelegationTimeoutMs` | integer | `150000`                    | Wall-clock budget; a timeout leaves the step's survey line untouched.                                                                                                                  |
| `curateDelegationHeader`    | string  | `x-claude-code-agent-id`    | Request header stamped on the auxiliary call; blank leaves it unmarked.                                                                                                                |
| `curateDelegationAgentId`   | string  | `freehand-curate`           | Value of that header.                                                                                                                                                                  |
| `curateCommand`             | string  | `'fhcxt-aux'`               | Slash command name (without `/`) that runs the fhcxt survey/apply loop on an auxiliary model; `''` disables it. Default model is `auxiliary-model`, or pass `provider/model` as input. |
| `commandTargetTokens`       | integer | `4000`                      | Approximate total context tokens the `/fhcxt-aux` fold aims to leave behind (stated to the auxiliary model as a target, not a hard cap).                                               |

---

[The survey line](../learn/the-survey-line.md)
